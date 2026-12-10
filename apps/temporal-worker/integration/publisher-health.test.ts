import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { MockActivityEnvironment } from '@temporalio/testing';
import { MongoClient } from 'mongodb';
import { PUBLISHER_HEALTH_COLLECTION, type PublisherHealthDoc, type Source } from '@technews/shared';
import { mongoPublisherHealth } from '../../backend/src/publisherHealth';
import { createSourceIngester, type IngestResult } from '../src/activities/ingest';
import { config } from '../src/config';
import { closeConnections } from '../src/db';

test('a publisher can serve unchanged news, fail independently and recover', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  config.mongoDb = `technews_publishers_${randomUUID().replaceAll('-', '')}`;
  config.mongoUrl = process.env.MONGO_TEST_URL ?? 'mongodb://127.0.0.1:27017';
  const client = new MongoClient(config.mongoUrl, { serverSelectionTimeoutMS: 5_000 });
  const readStatus = mongoPublisherHealth(client, config.mongoDb);
  const source: Source = { id: 'alpha', name: 'Alpha News', url: 'https://alpha.example/feed', category: 'dev', trustTier: 'press' };
  const other: Source = { ...source, id: 'beta', name: 'Beta News', url: 'https://beta.example/feed' };
  let alphaNumber = 1;
  let outage = false;
  const ingest = createSourceIngester(async (url) => {
    if (outage && url === source.url) return '';
    const link = new URL(`/news/${url === source.url ? alphaNumber : 1}`, url);
    return `<rss version="2.0"><channel><title>News</title><item><title>A software release</title><link>${link}</link></item></channel></rss>`;
  });
  const poll = (publisher: Source, scheduledAt?: number, attempt = 1) =>
    new MockActivityEnvironment({ attempt, retryPolicy: { maximumAttempts: 3 } })
      .run<[Source, number?], IngestResult, typeof ingest>(ingest, publisher, scheduledAt);
  const alpha = async () => {
    const publisher = (await readStatus()).find(({ id }) => id === source.id);
    assert.ok(publisher, 'Alpha News has a health record');
    return publisher;
  };

  try {
    assert.equal((await poll(source)).inserted, 1);
    const initial = await alpha();
    assert.ok(initial.lastSuccessAt);
    assert.ok(initial.lastNewArticleAt);

    // A write can reach the article collection before the health update completes.
    await client.db(config.mongoDb).collection<PublisherHealthDoc>(PUBLISHER_HEALTH_COLLECTION).updateOne({ _id: source.id }, { $unset: { lastNewArticleAt: '' } });
    t.mock.timers.tick(1);
    assert.equal((await poll(source)).inserted, 0);
    const unchanged = await alpha();
    assert.ok(unchanged.lastSuccessAt && unchanged.lastSuccessAt > initial.lastSuccessAt);
    assert.equal(unchanged.lastNewArticleAt, initial.lastNewArticleAt);

    outage = true;
    t.mock.timers.tick(1);
    const [failed, continued] = await Promise.allSettled([poll(source), poll(other)]);
    assert.equal(failed.status, 'rejected');
    assert.ok(continued.status === 'fulfilled' && continued.value.inserted === 1);
    const failedStatus = await alpha();
    assert.ok(failedStatus.lastFailureAt && failedStatus.lastFailureAt > unchanged.lastSuccessAt);
    assert.equal(failedStatus.lastSuccessAt, unchanged.lastSuccessAt);
    assert.equal(failedStatus.failedScheduledChecks, 0, 'Manual failures do not count');
    assert.ok((await readStatus()).find((publisher) => publisher.id === other.id)?.lastSuccessAt);

    for (let check = 1; check <= 3; check++) {
      t.mock.timers.tick(5 * 60_000);
      const scheduledAt = Date.now();
      await assert.rejects(poll(source, scheduledAt), /Feed unavailable/);
      assert.equal((await alpha()).failedScheduledChecks, check - 1, 'An early failed attempt is not a missed check');
      t.mock.timers.tick(1000);
      await assert.rejects(poll(source, scheduledAt, 3), /Feed unavailable/);
      assert.equal((await alpha()).failedScheduledChecks, check, 'Retries count once per scheduled check');
    }

    outage = false;
    alphaNumber++;
    t.mock.timers.tick(1);
    assert.equal((await poll(source)).inserted, 1);
    const recovered = await alpha();
    assert.ok(recovered.lastSuccessAt && recovered.lastSuccessAt > failedStatus.lastFailureAt);
    assert.equal(recovered.failedScheduledChecks, 0);
    assert.ok(recovered.lastNewArticleAt && recovered.lastNewArticleAt > initial.lastNewArticleAt);
  } finally {
    try {
      await closeConnections();
      await client.db(config.mongoDb).dropDatabase();
    } finally {
      await client.close();
    }
  }
});
