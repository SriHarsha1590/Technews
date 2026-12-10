import helmet from 'helmet';
import { publisherHealthMetrics } from './publisherHealth';
import express, { type ErrorRequestHandler, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import cors from 'cors';
import { z, ZodError } from 'zod';
import {
  AskRequest,
  DigestUpdate,
  FeedQuery,
  HistoryQuery,
  HistoryUpdate,
  OnboardingUpdate,
  PageQuery,
  PushSubscriptionBody,
  RETENTION_DAYS,
  StackUpdate,
  TERMS_VERSION,
  TermsAcceptance,
  StoryIdParam as StoryId,
  type AdminStatus,
  type ApiErrorBody,
  type FeedResponse,
  type HistoryPage,
  type PublisherHealth,
  type RefreshStatus,
  type StoryPage,
} from '@technews/shared';
import type { FeedStore, StoryStore } from './stores';
import type { UserStore } from './users';
import { getFeedPage } from './feed';
import { BadCursorError } from './cursor';
import { AuthError, bearerToken, type VerifyToken } from './auth';
import { CACHE } from './config';
import { AiUnavailable } from './ai';
import { ask, getExplainer, getTryGuide, type AssistDeps } from './assist';
import { RefreshUnavailable, type Refresher } from './refresh';
import { apiTelemetry } from './telemetry';

export interface Deps {
  feeds: FeedStore;
  stories: StoryStore;
  users: UserStore;
  verify: VerifyToken;
  assist: AssistDeps;
  refresher: Refresher;
  webOrigins: string[];
  vapidPublicKey: string;
  aiRequestsPerMinute?: number;
  requestsPerMinute?: number;
  userRequestsPerMinute?: number;
  /** Number of reverse proxies in front of the API (Nginx, Cloudflare, a load balancer). 0 when reachable directly. */
  trustProxy?: number;
  /** Who may start a Refresh. An empty list permits nobody. */
  refreshAdminUids?: string[];
  publisherHealth?: () => Promise<PublisherHealth[]>;
  /** Counts a hit for `key` in the current minute across all API instances (e.g. Redis). Absent or failing: per-process counting. */
  sharedCounter?: (key: string) => Promise<number>;
}

const PAGE_SIZE = 20;
const FOR_YOU_DAYS = 30; // "catch up": everything in your stack from the last month
const DAY = 86_400_000;
const READ_IDS_MAX = 2000; // the feed only holds RETENTION_DAYS of stories, so older reads can't be in it

function sendError(res: Response, status: number, code: string, message: string, details?: ApiErrorBody['error']['details']) {
  const body: ApiErrorBody = { error: { code, message, ...(details ? { details } : {}) } };
  res.status(status).set('Cache-Control', 'no-store').json(body);
}

/** Fixed one-minute window per caller (the IP). Shared across API instances when `shared` works, else per process. */
function perMinuteLimit(max: number, namespace: string, identity: (req: Request, res: Response) => string, shared?: (key: string) => Promise<number>, onLimit?: (scope: string) => void): RequestHandler {
  const hits = new Map<string, { windowStart: number; count: number }>();
  const local = (key: string, now: number) => {
    const h = hits.get(key);
    if (!h || now - h.windowStart >= 60_000) {
      if (hits.size > 10_000) hits.clear(); // never grows without bound
      hits.set(key, { windowStart: now, count: 1 });
      return { count: 1, retryAfter: 60 };
    }
    return { count: ++h.count, retryAfter: Math.ceil((h.windowStart + 60_000 - now) / 1000) };
  };
  return async (req, res, next) => {
    const now = Date.now();
    const key = `${namespace}:${identity(req, res)}`;
    let result: { count: number; retryAfter: number };
    try {
      result = shared ? { count: await shared(key), retryAfter: 60 - Math.floor((now % 60_000) / 1000) } : local(key, now);
    } catch {
      result = local(key, now); // Redis down: still protect the quota, per process
    }
    if (result.count > max) {
      onLimit?.(namespace);
      res.set('Retry-After', String(result.retryAfter));
      return sendError(res, 429, 'rate_limited', 'Too many requests. Wait a moment and try again.');
    }
    next();
  };
}

/** Reads `limit + 1` items: if the extra one exists there is a next page. */
function page(items: StoryPage['data'], offset: number): StoryPage {
  return {
    data: items.slice(0, PAGE_SIZE),
    meta: { nextCursor: items.length > PAGE_SIZE ? String(offset + PAGE_SIZE) : null },
  };
}

export function createApp({ feeds, stories, users, verify, assist, refresher, webOrigins, vapidPublicKey, aiRequestsPerMinute = 20, requestsPerMinute = 120, userRequestsPerMinute = 120, trustProxy = 0, refreshAdminUids = [], publisherHealth = async () => [], sharedCounter }: Deps) {
  const app = express();
  const telemetry = apiTelemetry();
  app.disable('x-powered-by');
  if (trustProxy > 0) app.set('trust proxy', trustProxy); // so req.ip is the visitor, not the proxy
  app.use(helmet());
  app.use(
    cors({
      origin: webOrigins,
      methods: ['GET', 'PUT', 'POST', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type'],
    }),
  );
  app.use(express.json({ limit: '64kb' })); // Ask sends up to 100 story ids and the last few messages
  app.use((req, res, next) => {
    const started = Date.now();
    res.on('finish', () => telemetry.request(req.method, res.statusCode, Date.now() - started));
    next();
  });
  app.use(perMinuteLimit(requestsPerMinute, 'global', (req) => req.ip ?? 'unknown', sharedCounter, telemetry.rateLimit));

  const v1 = express.Router();
  const aiLimit = perMinuteLimit(aiRequestsPerMinute, 'ai', (req) => req.ip ?? 'unknown', sharedCounter, telemetry.rateLimit);

  v1.get('/metrics', async (_req, res) => {
    const publisherMetrics = await publisherHealth().then(publisherHealthMetrics).catch(() => '');
    res.type('text/plain; version=0.0.4').send(telemetry.metrics().trimEnd() + '\n' + publisherMetrics);
  });

  // ---------- Public ----------

  v1.get('/health', async (_req, res) => {
    const [mongo, redis] = await Promise.all([stories.ping(), feeds.ping()]);
    // Redis down is "degraded", not "down": the feed still works from MongoDB.
    res.status(mongo ? 200 : 503).set('Cache-Control', 'no-store').json({ status: mongo ? (redis ? 'ok' : 'degraded') : 'down', mongo, redis });
  });

  v1.get('/feed', async (req, res) => {
    const query = FeedQuery.parse(req.query);
    const result = await getFeedPage(query, feeds, stories);
    if (!query.cursor && !query.q && !query.publisher && query.category === 'all') telemetry.feedPublishedAt(result.latestStoryAt ?? undefined);
    const body: FeedResponse = { data: result.cards, meta: { nextCursor: result.nextCursor, servedFrom: result.servedFrom, latestStoryAt: result.latestStoryAt } };
    res.set('Cache-Control', result.cacheControl).json(body);
  });

  v1.get('/publishers', async (_req, res) => {
    res.set('Cache-Control', CACHE.firstPage).json({ data: await stories.publishers() });
  });

  v1.get('/stories/:id', async (req, res) => {
    const id = StoryId.parse(req.params.id);
    const story = await stories.detail(id);
    if (!story) return sendError(res, 404, 'not_found', 'Story not found');
    res.set('Cache-Control', CACHE.story).json({ data: story });
  });

  // Watch: made by the AI on first view, then saved.
  v1.get('/stories/:id/explainer', aiLimit, async (req, res) => {
    const explainer = await getExplainer(StoryId.parse(req.params.id), assist);
    if (!explainer) return sendError(res, 404, 'not_found', 'Story not found');
    res.set('Cache-Control', CACHE.generated).json({ data: explainer });
  });

  // Try it steps: made by the AI on first view, then saved.
  v1.get('/stories/:id/try-guide', aiLimit, async (req, res) => {
    const guide = await getTryGuide(StoryId.parse(req.params.id), assist);
    if (!guide) return sendError(res, 404, 'not_found', 'Story not found');
    res.set('Cache-Control', CACHE.generated).json({ data: guide });
  });

  // Ask: answers only from the cards the reader has on screen.
  v1.post('/ask', aiLimit, async (req, res) => {
    const answer = await ask(AskRequest.parse(req.body ?? {}), assist);
    res.set('Cache-Control', 'no-store').json({ data: answer });
  });

  // Refresh: start the scrape -> summarize -> Try it pipeline now. Rate limited because it spends AI calls.
  // feedVersion lets the web app show each batch of new cards as soon as the worker publishes it.
  const feedVersion = () => feeds.currentVersion('all').catch(() => null);

  // Starting a run spends AI quota and requires an explicitly allowlisted administrator.
  v1.post('/refresh', async (req, res, next) => {
    const token = bearerToken(req.header('authorization'));
    if (!token) return sendError(res, 401, 'unauthorized', 'Sign in to refresh the feed');
    const { uid } = await verify(token);
    if (!refreshAdminUids.includes(uid)) return sendError(res, 403, 'forbidden', 'You are not allowed to refresh the feed');
    if ((await users.me(uid)).termsAcceptance?.version !== TERMS_VERSION) return sendError(res, 403, 'terms_required', 'Accept the current Terms of Use to continue');
    next();
  }, aiLimit, async (_req, res) => {
    const data: RefreshStatus = { ...(await refresher.start()), feedVersion: await feedVersion() };
    res.status(202).set('Cache-Control', 'no-store').json({ data });
  });

  v1.get('/refresh', async (_req, res) => {
    const data: RefreshStatus = { ...(await refresher.status()), feedVersion: await feedVersion() };
    res.set('Cache-Control', 'no-store').json({ data });
  });

  v1.get('/tags/popular', async (_req, res) => {
    const tags = await stories.popularTags(new Date(Date.now() - FOR_YOU_DAYS * DAY), 40);
    res.set('Cache-Control', CACHE.tags).json({ data: tags });
  });

  v1.get('/push/public-key', (_req, res) => {
    if (!vapidPublicKey) return sendError(res, 503, 'push_not_configured', 'Notifications are not set up on this server');
    res.set('Cache-Control', CACHE.tags).json({ data: { publicKey: vapidPublicKey } });
  });

  // ---------- Signed-in reader ----------

  const me = express.Router();

  // Every /me route needs a valid Firebase ID token: "Authorization: Bearer <token>".
  me.use(async (req: Request, res: Response, next: NextFunction) => {
    const token = bearerToken(req.header('authorization'));
    if (!token) return sendError(res, 401, 'unauthorized', 'Sign in to use this');
    res.locals.uid = (await verify(token)).uid;
    res.set('Cache-Control', CACHE.private);
    next();
  });
  me.use(perMinuteLimit(userRequestsPerMinute, 'user', (_req, res) => res.locals.uid as string, sharedCounter, telemetry.rateLimit));
  const uidOf = (res: Response) => res.locals.uid as string;

  me.get('/', async (_req, res) => {
    res.json({ data: await users.me(uidOf(res)) });
  });

  me.put('/terms', async (req, res) => {
    const { version } = TermsAcceptance.parse(req.body);
    res.json({ data: await users.acceptTerms(uidOf(res), version) });
  });

  // Allow device cleanup during sign-out even when an account has older terms.
  const pushEndpoint = z.object({ endpoint: z.string().min(1).max(1000) });
  me.delete('/push', async (req, res) => {
    const { endpoint } = pushEndpoint.parse(req.body);
    await users.removePush(uidOf(res), endpoint);
    res.status(204).end();
  });

  me.get('/capabilities', (_req, res) => {
    res.json({ data: { admin: refreshAdminUids.includes(uidOf(res)) } });
  });

  me.get('/admin', (_req, res, next) => {
    if (!refreshAdminUids.includes(uidOf(res))) return sendError(res, 403, 'forbidden', 'Administrator access required');
    next();
  });

  me.use(async (_req, res, next) => {
    const account = await users.me(uidOf(res));
    if (account.termsAcceptance?.version !== TERMS_VERSION) return sendError(res, 403, 'terms_required', 'Accept the current Terms of Use to continue');
    res.locals.account = account;
    next();
  });

  me.get('/admin', async (_req, res) => {
    const publisherStatus = publisherHealth().catch((error) => {
      console.warn(JSON.stringify({ time: new Date().toISOString(), event: 'publisher_health_unavailable', errorName: error instanceof Error ? error.name : 'UnknownError' }));
      return null;
    });
    const [mongo, redis, pipeline, version, publishers] = await Promise.all([stories.ping(), feeds.ping(), refresher.status(), feedVersion(), publisherStatus]);
    const data: AdminStatus = { mongo, redis, pipeline, feedVersion: version, publishers };
    res.json({ data });
  });

  me.put('/onboarding', async (req, res) => {
    const { stack } = OnboardingUpdate.parse(req.body ?? {});
    res.json({ data: await users.completeOnboarding(uidOf(res), stack) });
  });

  me.put('/stack', async (req, res) => {
    const { stack } = StackUpdate.parse(req.body);
    await users.setStack(uidOf(res), stack);
    res.json({ data: { stack } });
  });

  me.put('/digest', async (req, res) => {
    const digest = DigestUpdate.parse(req.body);
    await users.setDigest(uidOf(res), digest);
    res.json({ data: digest });
  });

  me.get('/feed', async (req, res) => {
    const offset = Number(PageQuery.parse(req.query).cursor ?? 0);
    const { stack } = res.locals.account as Awaited<ReturnType<UserStore['me']>>;
    const since = new Date(Date.now() - FOR_YOU_DAYS * DAY);
    const [cards, latestStoryAt] = await Promise.all([
      stories.byTags(stack, since, offset, PAGE_SIZE + 1),
      offset ? undefined : stories.latestStoryAt({ tags: stack }, since),
    ]);
    const result = page(cards, offset);
    res.json({ ...result, meta: { ...result.meta, latestStoryAt } });
  });

  me.get('/bookmarks/ids', async (_req, res) => {
    res.json({ data: await users.bookmarkIds(uidOf(res), 500) });
  });

  me.get('/bookmarks', async (req, res) => {
    const offset = Number(PageQuery.parse(req.query).cursor ?? 0);
    const cards = await users.bookmarkPage(uidOf(res), offset, PAGE_SIZE + 1);
    res.json({ data: cards.slice(0, PAGE_SIZE), meta: { nextCursor: cards.length > PAGE_SIZE ? String(offset + PAGE_SIZE) : null } });
  });

  me.put('/bookmarks/:storyId', async (req, res) => {
    const storyId = StoryId.parse(req.params.storyId);
    const [card] = await stories.cardsByIds([storyId]);
    if (!card) return sendError(res, 404, 'not_found', 'Story not found');
    await users.addBookmark(uidOf(res), card); // saving twice is fine
    res.status(204).end();
  });

  me.delete('/bookmarks/:storyId', async (req, res) => {
    await users.removeBookmark(uidOf(res), StoryId.parse(req.params.storyId));
    res.status(204).end();
  });

  // History: what the reader opened or watched. The feed marks these as read.
  me.get('/stats', async (_req, res) => {
    res.json({ data: await users.stats(uidOf(res)) });
  });

  me.get('/history/ids', async (_req, res) => {
    const since = new Date(Date.now() - (RETENTION_DAYS + 1) * DAY);
    res.json({ data: await users.readIds(uidOf(res), since, READ_IDS_MAX) });
  });

  me.get('/history', async (req, res) => {
    const { cursor, filter } = HistoryQuery.parse(req.query);
    const offset = Number(cursor ?? 0);
    const entries = await users.historyPage(uidOf(res), filter, offset, PAGE_SIZE + 1);
    const body: HistoryPage = {
      data: entries.slice(0, PAGE_SIZE),
      meta: { nextCursor: entries.length > PAGE_SIZE ? String(offset + PAGE_SIZE) : null },
    };
    res.json(body);
  });

  me.put('/history/:storyId', async (req, res) => {
    const storyId = StoryId.parse(req.params.storyId);
    const { watched } = HistoryUpdate.parse(req.body ?? {});
    const [story] = await stories.cardsByIds([storyId]);
    if (!story) return sendError(res, 404, 'not_found', 'Story not found');
    await users.recordRead(uidOf(res), story, watched);
    res.status(204).end();
  });

  me.delete('/history/:storyId', async (req, res) => {
    await users.removeHistory(uidOf(res), StoryId.parse(req.params.storyId));
    res.status(204).end();
  });

  me.delete('/history', async (_req, res) => {
    await users.clearHistory(uidOf(res));
    res.status(204).end();
  });

  me.post('/push', async (req, res) => {
    await users.savePush(uidOf(res), PushSubscriptionBody.parse(req.body));
    res.status(204).end();
  });

  me.post('/push/status', async (req, res) => {
    const { endpoint } = pushEndpoint.parse(req.body);
    res.json({ data: { enabled: await users.hasPush(uidOf(res), endpoint) } });
  });

  v1.use('/me', me);
  app.use('/api/v1', v1);
  app.use((_req, res) => sendError(res, 404, 'not_found', 'Route not found'));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof ZodError) {
      return sendError(res, 400, 'validation_error', 'Request validation failed',
        err.issues.map((i) => ({ field: i.path.join('.') || 'input', message: i.message })));
    }
    if (err instanceof AuthError) return sendError(res, err.code === 'unauthorized' ? 401 : 503, err.code, err.message);
    if (err instanceof BadCursorError) return sendError(res, 400, 'bad_cursor', 'Cursor is invalid; reload the feed from the top');
    if (err instanceof AiUnavailable) { telemetry.aiFailure(err.reason); return sendError(res, 503, 'ai_unavailable', err.message); }
    if (err instanceof RefreshUnavailable) return sendError(res, 503, 'refresh_unavailable', err.message);
    if (err?.type === 'entity.parse.failed') return sendError(res, 400, 'invalid_json', 'Request body is not valid JSON');
    if (err?.type === 'entity.too.large') return sendError(res, 413, 'too_large', 'Request body is too large');
    telemetry.error(500, err);
    sendError(res, 500, 'internal_error', 'Something went wrong'); // never leak internals
  };
  app.use(onError);
  return app;
}
