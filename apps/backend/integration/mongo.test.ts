import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { CONTENT_RETENTION_INDEXES, TERMS_VERSION, type BookmarkDoc, type HistoryDoc, type PushSubscriptionDoc, type Story, type StorySource, type UserDoc } from '@technews/shared';
import { ensureContentRetentionIndexes, ensureStoryTextIndex, mongoStoryStore, toCard } from '../src/stores';
import { getFeedPage } from '../src/feed';
import { ensureUserIndexes, mongoUserStore, USER_LIMITS } from '../src/users';

// Run explicitly with `npm run test:integration -w @technews/backend` against a real mongod.
const client = new MongoClient(process.env.MONGO_TEST_URL ?? 'mongodb://127.0.0.1:27017', {
  serverSelectionTimeoutMS: 5_000,
});
const dbName = `technews_integration_${randomUUID().replaceAll('-', '')}`;
const db = client.db(dbName);
const store = mongoUserStore(client, dbName);
const storyDocs = db.collection<Story>('stories');
const older = new Date('2025-01-01T00:00:00.000Z');

function storyDoc(n: number, overrides: Partial<Story> = {}): Story {
  const id = n.toString(16).padStart(24, '0');
  const title = `Story ${n}`;
  const primaryUrl = `https://example.com/${n}`;
  const primarySource: StorySource = { name: 'Example', url: primaryUrl, trustTier: 'official' };
  return {
    _id: id, title, summary: 'Saved summary', tags: ['test'], category: 'dev', primaryUrl, primarySource,
    sources: [primarySource], articleIds: [id], sourceCount: 1, matchTitles: [title], score: 0,
    publishedAt: older, createdAt: older, updatedAt: older, ...overrides,
  };
}

const card = (n: number) => toCard(storyDoc(n));

before(async () => {
  await client.connect();
  await Promise.all([ensureUserIndexes(client, dbName), ensureContentRetentionIndexes(client, dbName)]);
});
after(async () => {
  await db.dropDatabase().catch(() => {});
  await client.close();
});

test('concurrent writes retain each reader’s newest bookmarks, history and push subscriptions within caps', async () => {
  const readers = ['alice', 'bob'];
  for (const uid of readers) {
    await Promise.all([
      db.collection<BookmarkDoc>('bookmarks').insertMany(Array.from({ length: USER_LIMITS.bookmarks - 1 }, (_, n) => ({
        _id: `${uid}:${card(n).id}`, userId: uid, storyId: card(n).id, story: card(n), createdAt: older,
      }))),
      db.collection<HistoryDoc>('history').insertMany(Array.from({ length: USER_LIMITS.history - 1 }, (_, n) => ({
        _id: `${uid}:${card(n).id}`, userId: uid, storyId: card(n).id, story: card(n),
        firstReadAt: older, readAt: older, watchedAt: null,
      }))),
      db.collection<PushSubscriptionDoc>('push_subscriptions').insertMany(Array.from({ length: USER_LIMITS.subscriptions - 1 }, (_, n) => ({
        _id: `${uid}-old-${n}`, userId: uid, endpoint: `https://fcm.googleapis.com/fcm/send/old-${uid}-${n}`,
        keys: { p256dh: 'p', auth: 'a' }, createdAt: older,
      }))),
    ]);
  }

  const newCards = Array.from({ length: 24 }, (_, n) => card(10_000 + n));
  const endpoints = Array.from({ length: 12 }, (_, n) => `https://fcm.googleapis.com/fcm/send/new-${n}`);
  await Promise.all(readers.flatMap((uid) => [
    ...newCards.map((story) => store.addBookmark(uid, story)),
    ...newCards.map((story) => store.recordRead(uid, story, false)),
    ...endpoints.map((endpoint) => store.savePush(uid, { endpoint: `${endpoint}-${uid}`, keys: { p256dh: 'p', auth: 'a' } })),
  ]));

  for (const uid of readers) {
    assert.deepEqual(await store.stats(uid), {
      saved: USER_LIMITS.bookmarks,
      read: USER_LIMITS.history,
      watched: 0,
    });
    assert.equal(await db.collection('push_subscriptions').countDocuments({ userId: uid }), USER_LIMITS.subscriptions);
    for (const story of newCards) {
      assert.ok((await store.bookmarkIds(uid, USER_LIMITS.bookmarks)).includes(story.id));
      assert.ok((await store.readIds(uid, older, USER_LIMITS.history)).includes(story.id));
    }
    for (const endpoint of endpoints) {
      assert.ok(await db.collection('push_subscriptions').findOne({ userId: uid, endpoint: `${endpoint}-${uid}` }));
    }
  }
});

test('bookmarked card survives source story deletion', async () => {
  const story = card(30_000);
  await storyDocs.insertOne(storyDoc(30_000, { createdAt: new Date() }));
  await store.addBookmark('snapshot-reader', story);
  await storyDocs.deleteOne({ _id: story.id });
  assert.deepEqual(await store.bookmarkPage('snapshot-reader', 0, 1), [story]);
});

test('the Mongo feed includes other publishers before a high-volume source repeats', async () => {
  const store = mongoStoryStore(client, dbName);
  const now = Date.now();
  const recent = [
    { name: 'DEV Community', age: 0 },
    { name: 'DEV Community', age: 1 },
    { name: 'DEV Community', age: 2 },
    { name: 'GitHub Blog', age: 3 },
    { name: 'Ars Technica', age: 4 },
  ].map(({ name, age }, i) => {
    const primarySource: StorySource = { name, url: `https://example.com/${40_000 + i}`, trustTier: 'official' };
    return storyDoc(40_000 + i, {
      category: 'security',
      primarySource,
      sources: [primarySource],
      createdAt: new Date(now),
      publishedAt: new Date(now - age * 3_600_000),
      score: 10 - age,
    });
  });
  await storyDocs.insertMany(recent);

  const first = await store.topByScore('security', 0, 3);
  const next = await store.topByScore('security', 3, 3);
  assert.deepEqual(first.map((story) => story.primarySource.name), ['DEV Community', 'GitHub Blog', 'Ars Technica']);
  assert.deepEqual(next.map((story) => story.id), recent.slice(1, 3).map((story) => story._id));
});

test('story discovery combines keyword, category and credited publisher across pages', async () => {
  await ensureStoryTextIndex(client, dbName);
  const store = mongoStoryStore(client, dbName);
  const feeds = { currentVersion: async () => { throw new Error('Search should work without Redis'); }, ids: async () => null, ping: async () => false };
  const now = Date.now();
  const credited: StorySource = { name: 'Ars Technica', url: 'https://arstechnica.com/aurora', trustTier: 'press' };
  await storyDocs.insertMany(Array.from({ length: 7 }, (_, i) => {
    const story = storyDoc(50_000 + i);
    return {
      ...story,
      title: i === 3 ? 'A new telescope' : 'Aurora profiler released',
      category: i === 4 ? 'cloud' : 'dev',
      createdAt: new Date(now - (i === 5 ? 8 * 86_400_000 : 0)),
      publishedAt: new Date(now - (i >= 5 ? 8 * 86_400_000 : i * 1000)),
      sources: i === 2 ? [story.primarySource] : [story.primarySource, credited],
    };
  }));
  const query = { category: 'dev' as const, q: 'Aurora', publisher: credited.name, limit: 1 };
  const first = await getFeedPage(query, feeds, store);
  assert.deepEqual(first.cards.map(({ id }) => id), [card(50_000).id]);
  assert.ok(first.nextCursor);
  await storyDocs.insertOne(storyDoc(50_007, {
    title: 'Aurora profiler released', createdAt: new Date(Date.now() + 1),
    publishedAt: new Date(now + 1), sources: [credited],
  }));
  const second = await getFeedPage({ ...query, cursor: first.nextCursor }, feeds, store);
  assert.deepEqual(second.cards.map(({ id }) => id), [card(50_001).id]);
  assert.ok(second.nextCursor);
  const retained = await getFeedPage({ ...query, cursor: second.nextCursor }, feeds, store);
  assert.deepEqual(retained.cards.map(({ id }) => id), [card(50_006).id]);
  assert.equal(retained.nextCursor, null);
  assert.ok((await store.publishers()).includes(credited.name));
  await assert.rejects(getFeedPage({ ...query, publisher: 'Example', cursor: first.nextCursor }, feeds, store), /invalid for these filters/);
});

test('search finds full technology names when readers type a common abbreviation', async () => {
  await ensureStoryTextIndex(client, dbName);
  await storyDocs.insertOne(storyDoc(50_008, {
    title: 'Kubernetes scheduling improvements', createdAt: new Date(), publishedAt: new Date(),
  }));
  const stories = mongoStoryStore(client, dbName);
  const feeds = { currentVersion: async () => null, ids: async () => null, ping: async () => false };
  const results = await getFeedPage({ category: 'all', q: 'k8s releases', limit: 10 }, feeds, stories);
  assert.ok(results.cards.some(({ id }) => id === card(50_008).id));
});

test('misspelled keywords find coverage across publishers and pages', async () => {
  await ensureStoryTextIndex(client, dbName);
  const now = new Date();
  const primarySource = { name: 'NVIDIA Blog', url: 'https://blogs.nvidia.com/', trustTier: 'official' as const };
  await storyDocs.insertMany([
    storyDoc(50_009, { title: 'NVIDIA announces a graphics update', createdAt: now, publishedAt: now, primarySource }),
    storyDoc(50_010, { title: 'What NVIDIA GPU owners should know', createdAt: now, publishedAt: now }),
    storyDoc(50_011, { title: 'Kubernetes adds a new scheduler', createdAt: now, publishedAt: now }),
  ]);
  const stories = mongoStoryStore(client, dbName);
  const feeds = { currentVersion: async () => null, ids: async () => null, ping: async () => false };
  const query = { category: 'all' as const, q: 'nvdia', limit: 1 };
  const first = await getFeedPage(query, feeds, stories);
  assert.ok(first.nextCursor);
  const second = await getFeedPage({ ...query, cursor: first.nextCursor }, feeds, stories);
  assert.deepEqual([...first.cards, ...second.cards].map(({ id }) => id), [card(50_009).id, card(50_010).id]);
  assert.equal(second.nextCursor, null);
  const other = await getFeedPage({ ...query, q: 'kuberentes' }, feeds, stories);
  assert.ok(other.cards.some(({ id }) => id === card(50_011).id));
  const unrelated = await getFeedPage({ ...query, q: 'xyzxyz' }, feeds, stories);
  assert.equal(unrelated.cards.length, 0);
});

test('Terms acceptance and onboarding preserve an existing reader’s settings', async () => {
  const uid = 'legacy-reader';
  const digest = { enabled: true, hour: 8, timeZone: 'Asia/Kolkata' };
  await db.collection<UserDoc>('users').insertOne({ _id: uid, stack: ['react'], digest, createdAt: older, updatedAt: older });
  assert.equal((await store.me(uid)).onboardingCompleted, true);
  const accepted = await store.acceptTerms(uid, TERMS_VERSION);
  assert.deepEqual((await store.acceptTerms(uid, TERMS_VERSION)).termsAcceptance, accepted.termsAcceptance);
  assert.deepEqual((await store.completeOnboarding(uid)).stack, ['react']);
  assert.deepEqual((await store.me(uid)).digest, digest);
  assert.equal((await store.completeOnboarding('new-reader', ['vite'])).onboardingCompleted, true);
});

test('feed freshness reflects new matching stories and respects the published snapshot', async () => {
  const store = mongoStoryStore(client, dbName);
  const olderStory = new Date(Date.now() - 10_000);
  const newerStory = new Date(Date.now() - 5_000);
  await storyDocs.insertMany([
    storyDoc(30_001, { tags: ['react'], createdAt: olderStory, publishedAt: olderStory, score: 1 }),
    storyDoc(30_002, { tags: ['vite'], createdAt: newerStory, publishedAt: olderStory }),
  ]);
  assert.equal(await store.latestStoryAt({ category: 'dev' }, older, olderStory.getTime()), olderStory.toISOString());
  assert.equal(await store.latestStoryAt({ category: 'dev' }, older, newerStory.getTime()), newerStory.toISOString());
  assert.equal(await store.latestStoryAt({ tags: ['react'] }, older), olderStory.toISOString());
  assert.equal(await store.latestStoryAt({ category: 'ai' }, older), null);
});

test('only content collections have insertion-time TTL indexes', async () => {
  for (const [collection, expected] of [
    ['articles', CONTENT_RETENTION_INDEXES.articles],
    ['stories', CONTENT_RETENTION_INDEXES.stories],
  ] as const) {
    const indexes = await db.collection(collection).indexes();
    const actual = indexes.find((index) => index.name === expected.name);
    assert.deepEqual(actual?.key, expected.key);
    assert.equal(actual?.expireAfterSeconds, expected.expireAfterSeconds);
  }
  for (const collection of ['users', 'bookmarks', 'history', 'push_subscriptions']) {
    assert.ok((await db.collection(collection).indexes()).every((index) => index.expireAfterSeconds === undefined));
  }
});
