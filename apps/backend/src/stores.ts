// Data access behind small interfaces, so routes can be tested with in-memory fakes.
import { MongoClient, type Collection, type Filter } from 'mongodb';
import type { RedisClientType } from 'redis';
import { CONTENT_RETENTION_INDEXES, FEED_MAX_ITEMS, FEED_WINDOW_HOURS, feedCurrentKey, feedKey, rankFeedStories, readableBrief, RETENTION_DAYS, type FeedName, type FeedQuery, type PopularTag, type Story, type StoryCard, type StoryDetail } from '@technews/shared';

export interface FeedStore {
  currentVersion(feed: FeedName): Promise<number | null>;
  /** Ids in rank order, or null if that snapshot no longer exists. */
  ids(feed: FeedName, version: number, offset: number, count: number): Promise<string[] | null>;
  ping(): Promise<boolean>;
}

export interface StoryStore {
  /** Cards in the same order as `ids`; ids with no story are skipped. */
  cardsByIds(ids: string[]): Promise<StoryCard[]>;
  /** Used when Redis has nothing: rank recent stories using the same publisher mix. */
  topByScore(feed: FeedName, offset: number, count: number): Promise<StoryCard[]>;
  searchFeed(query: FeedQuery, through: Date, offset: number, count: number): Promise<StoryCard[]>;
  publishers(): Promise<string[]>;
  detail(id: string): Promise<StoryDetail | null>;
  /** "For you": stories tagged with any of `tags`, newest first. */
  byTags(tags: string[], since: Date, offset: number, count: number): Promise<StoryCard[]>;
  latestStoryAt(scope: { category: FeedName } | { tags: string[] }, since: Date, publishedThrough?: number): Promise<string | null>;
  /** Most used tags since `since`, for the "My stack" picker. */
  popularTags(since: Date, limit: number): Promise<PopularTag[]>;
  ping(): Promise<boolean>;
}

const CARD_FIELDS = {
  _id: 1, title: 1, summary: 1, tags: 1, category: 1, primaryUrl: 1, primarySource: 1, imageUrl: 1, author: 1, sourceCount: 1, publishedAt: 1,
  tryLinks: 1,
} as const;

type CardDoc = Pick<Story, keyof typeof CARD_FIELDS>;

function retainedStories(through: Date): Filter<Story> {
  const window = { $gte: new Date(through.getTime() - FEED_WINDOW_HOURS * 3_600_000), $lte: through };
  return { $or: [{ createdAt: window }, { createdAt: { $exists: false }, publishedAt: window }] };
}

const searchAliases = new Map([
  ['k8s', 'kubernetes'], ['js', 'javascript'], ['ts', 'typescript'],
  ['llm', '"large language model"'], ['ai', '"artificial intelligence"'],
]);

function searchTerms(query: string) {
  const words = query.match(/-?"[^"]*"|\S+/g) ?? [];
  const aliases = words.flatMap((word) => {
    const alias = searchAliases.get(word.toLowerCase());
    return alias && (!alias.includes('"') || words.length === 1) ? [alias] : [];
  });
  return [query, ...new Set(aliases)].join(' ');
}

/** A single changed, missing, extra, or transposed character. */
function matchesNearbyWord(term: string, word: string): boolean {
  if (Math.abs(term.length - word.length) > 1) return false;
  const [shorter, longer] = term.length <= word.length ? [term, word] : [word, term];
  let index = 0;
  while (index < shorter.length && shorter[index] === longer[index]) index++;
  if (shorter.length < longer.length) return shorter.slice(index) === longer.slice(index + 1);
  if (shorter.slice(index + 1) === longer.slice(index + 1)) return true;
  return shorter[index] === longer[index + 1] && shorter[index + 1] === longer[index] &&
    shorter.slice(index + 2) === longer.slice(index + 2);
}

export function toCard(s: CardDoc): StoryCard {
  return {
    id: s._id,
    title: s.title,
    summary: readableBrief(s.summary),
    tags: s.tags,
    category: s.category,
    primaryUrl: s.primaryUrl,
    primarySource: s.primarySource,
    imageUrl: s.imageUrl ?? null,
    author: s.author ?? null,
    sourceCount: s.sourceCount,
    publishedAt: new Date(s.publishedAt).toISOString(),
    // Only what the button needs; the link text and internal fields stay on the server.
    tryLinks: (s.tryLinks ?? []).map((l) => ({ type: l.type, url: l.url, domain: l.domain, checkedAt: new Date(l.checkedAt).toISOString() })),
  };
}

export function mongoStoryStore(client: MongoClient, dbName: string): StoryStore {
  const col: Collection<Story> = client.db(dbName).collection<Story>('stories');
  async function cardsByIds(ids: string[]): Promise<StoryCard[]> {
    if (!ids.length) return [];
    const docs = await col.find({ _id: { $in: ids } }).project<CardDoc>(CARD_FIELDS).toArray();
    const byId = new Map(docs.map((d) => [d._id, d])); // $in does not keep order
    return ids.flatMap((id) => {
      const d = byId.get(id);
      return d ? [toCard(d)] : [];
    });
  }

  return {
    cardsByIds,
    async topByScore(feed, offset, count) {
      if (offset >= FEED_MAX_ITEMS) return [];
      const since = new Date(Date.now() - FEED_WINDOW_HOURS * 3_600_000);
      const candidates = await col
        .find({ publishedAt: { $gte: since }, ...(feed === 'all' ? {} : { category: feed }) })
        .project<Pick<Story, '_id' | 'primarySource' | 'score'>>({ _id: 1, 'primarySource.name': 1, score: 1 })
        .toArray();
      const ids = rankFeedStories(candidates).slice(offset, Math.min(offset + count, FEED_MAX_ITEMS)).map((story) => story._id);
      return cardsByIds(ids);
    },
    async searchFeed({ category, q, publisher }, through, offset, count) {
      const scope: Filter<Story> = {
        ...retainedStories(through),
        ...(category === 'all' ? {} : { category }),
        ...(publisher ? { $and: [{ $or: [{ 'primarySource.name': publisher }, { 'sources.name': publisher }] }] } : {}),
      };
      const filter: Filter<Story> = q ? { ...scope, $text: { $search: searchTerms(q) } } : scope;
      const docs = await col.find(filter)
        .sort(q ? { relevance: { $meta: 'textScore' }, publishedAt: -1, _id: 1 } : { publishedAt: -1, _id: 1 })
        .skip(offset)
        .limit(count)
        .project<CardDoc>(CARD_FIELDS)
        .toArray();
      const term = q?.normalize('NFKC').toLowerCase() ?? '';
      if (docs.length || !/^[\p{L}\p{N}]{4,40}$/u.test(term) || offset >= FEED_MAX_ITEMS) return docs.map(toCard);
      // An exhausted page of exact results must not turn into a typo search.
      if (offset && await col.findOne(filter, { projection: { _id: 1 } })) return [];

      const candidates = await col.find(scope)
        .sort({ publishedAt: -1, _id: 1 })
        .limit(FEED_MAX_ITEMS)
        .project<Pick<Story, '_id' | 'title' | 'tags' | 'matchTitles'>>({ title: 1, tags: 1, matchTitles: 1 })
        .toArray();
      const ids = candidates.filter((story) => {
        const text = [story.title, ...(story.tags ?? []), ...(story.matchTitles ?? [])].join(' ');
        const words = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
        return words.some((word) => matchesNearbyWord(term, word));
      }).slice(offset, offset + count).map(({ _id }) => _id);
      return cardsByIds(ids);
    },
    async publishers() {
      const filter = retainedStories(new Date());
      const [primary, others] = await Promise.all([col.distinct('primarySource.name', filter), col.distinct('sources.name', filter)]);
      return [...new Set([...primary, ...others])].filter(Boolean).sort((a, b) => a.localeCompare(b));
    },
    async byTags(tags, since, offset, count) {
      if (!tags.length) return [];
      const docs = await col
        .find({ tags: { $in: tags }, publishedAt: { $gte: since } })
        .sort({ publishedAt: -1, _id: 1 })
        .skip(offset)
        .limit(count)
        .project<CardDoc>(CARD_FIELDS)
        .toArray();
      return docs.map(toCard);
    },
    async latestStoryAt(scope, since, publishedThrough) {
      const filter: Filter<Story> = { publishedAt: { $gte: since } };
      if ('tags' in scope) {
        if (!scope.tags.length) return null;
        filter.tags = { $in: scope.tags };
      } else if (scope.category !== 'all') {
        filter.category = scope.category;
      }
      if (publishedThrough !== undefined) filter.createdAt = { $lte: new Date(publishedThrough) };
      const newest = await col.findOne(filter, { sort: { createdAt: -1 }, projection: { createdAt: 1 } });
      return newest?.createdAt?.toISOString() ?? null;
    },
    async popularTags(since, limit) {
      return col
        .aggregate<PopularTag>([
          { $match: { publishedAt: { $gte: since } } },
          { $unwind: '$tags' },
          { $group: { _id: '$tags', count: { $sum: 1 } } },
          { $sort: { count: -1, _id: 1 } },
          { $limit: limit },
          { $project: { _id: 0, tag: '$_id', count: 1 } },
        ])
        .toArray();
    },
    async detail(id) {
      const d = await col.findOne({ _id: id }, { projection: { ...CARD_FIELDS, sources: 1 } });
      return d ? { ...toCard(d), sources: d.sources } : null;
    },
    async ping() {
      try {
        await client.db(dbName).command({ ping: 1 });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** A card plus whatever Watch and Try it already generated for it. */
export type AiStory = StoryCard & Pick<Story, 'explainer' | 'tryGuide'>;

/** What Watch, Try it steps and Ask read and save. */
export interface AssistStore {
  story(id: string): Promise<AiStory | null>;
  /** Same order as `ids`; ids with no story are skipped. */
  stories(ids: string[]): Promise<AiStory[]>;
  /** This week's stories that best match `query`, skipping `exclude` (already in the prompt). */
  search(query: string, limit: number, exclude: string[]): Promise<AiStory[]>;
  saveExplainer(id: string, explainer: NonNullable<Story['explainer']>): Promise<void>;
  saveTryGuide(id: string, tryGuide: NonNullable<Story['tryGuide']>): Promise<void>;
}

/** Ask searches the whole week's news, not just the cards on screen. Safe to call on every start. */
export async function ensureStoryTextIndex(client: MongoClient, dbName: string): Promise<void> {
  await client
    .db(dbName)
    .collection('stories')
    .createIndex({ title: 'text', matchTitles: 'text', tags: 'text', summary: 'text' }, {
      name: 'story_text',
      weights: { title: 5, matchTitles: 3, tags: 3, summary: 1 },
    });
}

/** TTL uses insertion timestamps so later updates do not extend retention. */
export async function ensureContentRetentionIndexes(client: MongoClient, dbName: string): Promise<void> {
  const db = client.db(dbName);
  await Promise.all([
    db.collection('articles').createIndex(CONTENT_RETENTION_INDEXES.articles.key, { name: CONTENT_RETENTION_INDEXES.articles.name, expireAfterSeconds: CONTENT_RETENTION_INDEXES.articles.expireAfterSeconds }),
    db.collection('stories').createIndex(CONTENT_RETENTION_INDEXES.stories.key, { name: CONTENT_RETENTION_INDEXES.stories.name, expireAfterSeconds: CONTENT_RETENTION_INDEXES.stories.expireAfterSeconds }),
  ]);
}

export function mongoAssistStore(client: MongoClient, dbName: string): AssistStore {
  const col: Collection<Story> = client.db(dbName).collection<Story>('stories');
  const fields = { ...CARD_FIELDS, explainer: 1, tryGuide: 1 } as const;
  type Doc = CardDoc & Pick<Story, 'explainer' | 'tryGuide'>;
  const toAiStory = (d: Doc): AiStory => ({ ...toCard(d), explainer: d.explainer, tryGuide: d.tryGuide });
  return {
    async story(id) {
      const d = await col.findOne({ _id: id }, { projection: fields });
      return d ? toAiStory(d as Doc) : null;
    },
    async stories(ids) {
      if (!ids.length) return [];
      const docs = await col.find({ _id: { $in: ids } }).project<Doc>(fields).toArray();
      const byId = new Map(docs.map((d) => [d._id, d]));
      return ids.flatMap((id) => {
        const d = byId.get(id);
        return d ? [toAiStory(d)] : [];
      });
    },
    async search(query, limit, exclude) {
      if (!query.trim()) return [];
      const since = new Date(Date.now() - RETENTION_DAYS * 86_400_000);
      const docs = await col
        .find({ $text: { $search: query.slice(0, 500) }, publishedAt: { $gte: since }, _id: { $nin: exclude } })
        .project<Doc>({ ...fields, score: { $meta: 'textScore' } })
        .sort({ score: { $meta: 'textScore' } })
        .limit(limit)
        .toArray();
      return docs.map(toAiStory);
    },
    async saveExplainer(id, explainer) {
      await col.updateOne({ _id: id }, { $set: { explainer } });
    },
    async saveTryGuide(id, tryGuide) {
      await col.updateOne({ _id: id }, { $set: { tryGuide } });
    },
  };
}

export function redisFeedStore(redis: Pick<RedisClientType, "get" | "exists" | "zRange" | "ping">): FeedStore {
  return {
    async currentVersion(feed) {
      const v = await redis.get(feedCurrentKey(feed));
      return v ? Number(v) : null;
    },
    async ids(feed, version, offset, count) {
      const key = feedKey(feed, version);
      const [exists, ids] = await Promise.all([redis.exists(key), redis.zRange(key, offset, offset + count - 1, { REV: true })]);
      return exists ? ids : null;
    },
    async ping() {
      try {
        return (await redis.ping()) === 'PONG';
      } catch {
        return false;
      }
    },
  };
}
