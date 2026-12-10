import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { FEED_NAMES, PUBLISHER_LENGTH, SEARCH_LENGTH, type FeedName, type StoryFilters, type StoryPage } from '@technews/shared';
import { fetchFeed, fetchForYou } from './api';
import { useAuth } from './auth';

export type View = FeedName | 'foryou';

export function readView(params: URLSearchParams): View {
  if (params.get('view') === 'foryou') return 'foryou';
  const category = params.get('category');
  return FEED_NAMES.find((name) => name === category) ?? 'all';
}

export function readStoryFilters(params: URLSearchParams): StoryFilters {
  return {
    q: (params.get('q') ?? '').trim().slice(0, SEARCH_LENGTH),
    publisher: (params.get('publisher') ?? '').trim().slice(0, PUBLISHER_LENGTH),
  };
}

export function viewHref(view: View, filters?: StoryFilters): string {
  if (view === 'foryou') return '/?view=foryou';
  const params = new URLSearchParams();
  if (view !== 'all') params.set('category', view);
  if (filters?.q) params.set('q', filters.q);
  if (filters?.publisher) params.set('publisher', filters.publisher);
  return params.size ? `/?${params}` : '/';
}

export function useReaderFeed(view: View, stack: string[], enabled: boolean, filters: StoryFilters) {
  const { user, token } = useAuth();
  const qc = useQueryClient();
  const [dismissed, setDismissed] = useState<Record<string, string>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState('');
  const [scrollReset, setScrollReset] = useState(0);
  const loading = useRef(false);
  const filtered = view !== 'foryou' && Boolean(filters.q || filters.publisher);
  const feedKey = view === 'foryou' ? ['foryou', user?.uid, stack] : ['feed', view, filters.q, filters.publisher];
  const scope = JSON.stringify(feedKey);
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const probeKey = ['latest-published', scope];
  const fetchPage = async (cursor?: string): Promise<StoryPage> =>
    view === 'foryou' ? fetchForYou(await token(), cursor) : fetchFeed(view, cursor, !cursor, filters);
  const query = useInfiniteQuery({
    queryKey: feedKey,
    queryFn: ({ pageParam }) => fetchPage(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.meta.nextCursor ?? undefined,
    staleTime: Infinity,
    enabled,
  });
  const first = query.data?.pages[0];
  const probe = useQuery({
    queryKey: probeKey,
    queryFn: () => fetchPage(),
    enabled: enabled && !filtered && Boolean(first),
    staleTime: 60_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const marker = probe.data?.meta.latestStoryAt;
  const baseline = first?.meta.latestStoryAt;
  const lastFeedUpdate = baseline ?? query.dataUpdatedAt;
  const showingOlderFeed = Boolean(first?.data.length && (probe.isError ||
    (!filtered && view === 'all' && marker && probe.dataUpdatedAt - Date.parse(marker) > 20 * 60_000)));
  const hasNewStories = Boolean(marker && marker > (baseline ?? '') && marker > (dismissed[scope] ?? ''));

  useEffect(() => {
    if (!message) return;
    const timeout = setTimeout(() => setMessage(''), 5000);
    return () => clearTimeout(timeout);
  }, [message]);

  async function refresh(apply: boolean, beforeScrollReset?: () => void) {
    if (!enabled || loading.current) return false;
    loading.current = true;
    setRefreshing(true);
    setMessage('');
    try {
      const { data: latest, isError } = await probe.refetch({ cancelRefetch: false });
      if (isError || !latest) throw new Error('Could not load the latest stories');
      if (apply) {
        await qc.cancelQueries({ queryKey: feedKey, exact: true });
        qc.setQueryData<InfiniteData<StoryPage>>(feedKey, { pages: [latest], pageParams: [undefined] });
        setDismissed((values) => ({ ...values, [scope]: latest.meta.latestStoryAt ?? '' }));
        if (activeScope.current === scope) {
          beforeScrollReset?.();
          setScrollReset((value) => value + 1);
        }
      }
      const previousIds = first?.data.map(({ id }) => id);
      const currentIds = latest.data.map(({ id }) => id);
      const unchanged = JSON.stringify(previousIds) === JSON.stringify(currentIds) && baseline === latest.meta.latestStoryAt;
      if (activeScope.current === scope && (apply || unchanged)) setMessage(unchanged ? 'You’re up to date.' : 'Latest stories loaded.');
      return true;
    } catch {
      if (activeScope.current === scope) setMessage('Could not check for new stories. Try again.');
      return false;
    } finally {
      loading.current = false;
      setRefreshing(false);
    }
  }

  return {
    query, refresh, refreshing, message, clearMessage: () => setMessage(''), scrollReset,
    hasNewStories, showingOlderFeed, lastFeedUpdate: new Date(lastFeedUpdate).toISOString(),
    dismiss: () => { if (marker) setDismissed((values) => ({ ...values, [scope]: marker })); },
  };
}
