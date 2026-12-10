import Parser from 'rss-parser';
import { Context, log } from '@temporalio/activity';
import { PUBLISHER_HEALTH_COLLECTION, RETENTION_DAYS, type Article, type PublisherHealthDoc, type Source } from '@technews/shared';
import { safeFetchFeed } from '@technews/shared/safe-fetch';
import { SOURCES } from '../sources';
import { articles, database } from '../db';
import { articleId } from '../url';
import { USER_AGENT } from '../config';
import { authorOf, imageOf, type FeedItemMedia } from '../media';

const MAX_ITEMS_PER_SOURCE = 40;
const SNIPPET_MAX_CHARS = 1500; // enough for the AI to summarize (arXiv abstracts are ~1500), still not the full article
type Item = Parser.Item & FeedItemMedia & { 'content:encodedSnippet'?: string };
const parser = new Parser<Record<string, unknown>, Item>({
  timeout: 20_000,
  headers: { 'User-Agent': USER_AGENT },
  customFields: {
    item: [
      ['media:content', 'mediaContent', { keepArray: true }],
      ['media:thumbnail', 'mediaThumbnail', { keepArray: true }],
    ],
  },
});

/**
 * The longer of the description and the content:encoded intro. Some feeds (Ars Technica) put a one-line teaser in
 * the description and the opening paragraphs in content:encoded, and their pages block bots, so this is all we get.
 */
function snippetOf(item: Item): string {
  const [best] = [item['content:encodedSnippet'] ?? '', item.contentSnippet ?? '']
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .sort((a, b) => b.length - a.length);
  return best.slice(0, SNIPPET_MAX_CHARS);
}

export interface IngestResult {
  sourceId: string;
  fetched: number;
  inserted: number;
}

export async function listSources(): Promise<Source[]> {
  return SOURCES;
}

async function updatePublisherHealth(source: Source, dates: { lastSuccessAt?: Date; lastFailureAt?: Date }, scheduledAt?: number) {
  try {
    const health = (await database()).collection<PublisherHealthDoc>(PUBLISHER_HEALTH_COLLECTION);
    // Read from stored articles so a retried or partially acknowledged write still contributes to freshness.
    const newest = dates.lastSuccessAt ? await (await articles()).findOne<Pick<Article, 'fetchedAt'>>(
      { sourceId: source.id }, { sort: { fetchedAt: -1 }, projection: { _id: 0, fetchedAt: 1 } },
    ) : null;
    const timestamps = { ...dates, ...(newest ? { lastNewArticleAt: newest.fetchedAt } : {}) };
    const latestDates = Object.fromEntries(Object.entries(timestamps).map(([key, date]) => [
      key, { $max: [`$${key}`, date] },
    ]));
    let scheduleHealth = {};
    if (dates.lastSuccessAt) {
      scheduleHealth = {
        failedScheduledChecks: {
          $cond: [{ $gte: [dates.lastSuccessAt, { $ifNull: ['$lastFailureAt', new Date(0)] }] }, 0, '$failedScheduledChecks'],
        },
      };
    } else if (scheduledAt !== undefined) {
      const schedule = new Date(scheduledAt);
      const newFailure = { $and: [
        { $gt: [schedule, { $ifNull: ['$lastFailedScheduleAt', new Date(0)] }] },
        { $gt: [dates.lastFailureAt, { $ifNull: ['$lastSuccessAt', new Date(0)] }] },
      ] };
      scheduleHealth = {
        lastFailedScheduleAt: { $max: ['$lastFailedScheduleAt', schedule] },
        failedScheduledChecks: {
          $cond: [newFailure, { $min: [3, { $add: [{ $ifNull: ['$failedScheduledChecks', 0] }, 1] }] }, '$failedScheduledChecks'],
        },
      };
    }
    await health.updateOne({ _id: source.id }, [{
      $set: { ...latestDates, ...scheduleHealth, name: { $literal: source.name } },
    }], { upsert: true });
  } catch {
    log.warn('could not record publisher health', { source: source.id });
  }
}

/** Fetch and save in one activity to keep article text out of workflow history. */
export const ingestSource = createSourceIngester((url) => safeFetchFeed(url, { userAgent: USER_AGENT, timeoutMs: 20_000 }));

export function createSourceIngester(fetchFeed: (url: string) => Promise<string>) {
  return async (source: Source, scheduledAt?: number): Promise<IngestResult> => {
    const checkedAt = new Date();
    let feed: Awaited<ReturnType<typeof parser.parseString>>;
    try {
      const xml = await fetchFeed(source.url);
      if (!xml) throw new Error(`Feed unavailable: ${source.id}`);
      feed = await parser.parseString(xml);
    } catch (error) {
      const { attempt, retryPolicy } = Context.current().info;
      const maxAttempts = retryPolicy?.maximumAttempts;
      // An early attempt can fail and recover in the same scheduled run.
      const exhausted = maxAttempts !== undefined && maxAttempts > 0 && attempt >= maxAttempts;
      await updatePublisherHealth(source, { lastFailureAt: checkedAt }, exhausted ? scheduledAt : undefined);
      throw error;
    }

    try {
      return await saveFeedItems(source, feed.items ?? []);
    } finally {
      // A healthy fetch can return articles we already know about.
      await updatePublisherHealth(source, { lastSuccessAt: checkedAt });
    }
  };
}

async function saveFeedItems(source: Source, items: Item[]): Promise<IngestResult> {
  const now = new Date();
  const oldest = now.getTime() - RETENTION_DAYS * 86_400_000;
  const docs: Article[] = [];

  for (const item of items.slice(0, MAX_ITEMS_PER_SOURCE)) {
    if (!item.link || !item.title) continue;
    let id: string;
    try {
      const url = new URL(item.link);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
      id = articleId(item.link);
    } catch {
      continue; // malformed link in the feed
    }
    const published = item.isoDate ? new Date(item.isoDate) : null;
    if (published && published.getTime() < oldest) continue; // past retention: would be deleted right away
    docs.push({
      _id: id,
      url: item.link,
      title: item.title.trim(),
      snippet: snippetOf(item),
      imageUrl: imageOf(item, item.link),
      author: source.aggregator ? null : authorOf(item),
      sourceId: source.id,
      sourceName: source.name,
      category: source.category,
      trustTier: source.trustTier,
      publishedAt: published && !isNaN(published.getTime()) ? published : null,
      fetchedAt: now,
      status: 'new',
      summaryAttempts: 0,
    });
  }

  let inserted = 0;
  if (docs.length) {
    // $setOnInsert: a story we already have is left untouched, so re-runs and retries are harmless.
    const res = await (await articles()).bulkWrite(
      docs.map(({ _id, ...rest }) => ({ updateOne: { filter: { _id }, update: { $setOnInsert: rest }, upsert: true } })),
      { ordered: false },
    );
    inserted = res.upsertedCount;
  }
  log.info('ingested source', { source: source.id, fetched: docs.length, inserted });
  return { sourceId: source.id, fetched: docs.length, inserted };
}
