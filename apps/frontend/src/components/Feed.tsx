import { useEffect, useLayoutEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import type { StoryCard } from '@technews/shared';
import type { useReaderFeed } from '../readerFeed';
import { Link, storyHref } from '../router';
import { CATEGORY_LABEL, timeAgo } from '../format';
import { StoryPhoto } from './StoryPhoto';
import { Icon } from './Icon';

interface Props {
  query: ReturnType<typeof useReaderFeed>['query'];
  label: string;
  empty: ReactNode;
  search?: ReactNode;
  feedHref: string;
  scrollReset: number;
  readIds?: ReadonlySet<string>;
  onRefresh: () => void;
}

const positionKey = (href: string) => `technews:feed-position:${href}`;
const focusKey = (href: string) => `technews:feed-focus:${href}`;

export function clearFeedPosition(href: string) {
  sessionStorage.removeItem(positionKey(href));
  sessionStorage.removeItem(focusKey(href));
}

export function Feed({ query, label, empty, search, feedHref, scrollReset, readIds, onRefresh }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const restored = useRef('');
  const pull = useRef<{ x: number; y: number } | null>(null);
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = query;
  const stories = query.data?.pages.flatMap((page) => page.data) ?? [];

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !query.data || restored.current === feedHref) return;
    restored.current = feedHref;
    el.scrollTop = Number(sessionStorage.getItem(positionKey(feedHref))) || 0;
    const focusId = sessionStorage.getItem(focusKey(feedHref));
    if (focusId) {
      document.getElementById(`browse-title-${focusId}`)?.querySelector('a')?.focus({ preventScroll: true });
      sessionStorage.removeItem(focusKey(feedHref));
    }
  }, [feedHref, query.data]);

  useLayoutEffect(() => {
    if (scrollReset > 0) scroller.current?.scrollTo({ top: Number(sessionStorage.getItem(positionKey(feedHref))) || 0 });
  }, [scrollReset, feedHref]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNextPage) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !isFetchingNextPage) void fetchNextPage();
    }, { root: scroller.current, rootMargin: '0px 0px 320px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, query.data]);

  return (
    <div className="feed browse" ref={scroller} tabIndex={0} aria-label={label} aria-busy={query.isFetching}
      onTouchStart={(event) => {
        const t = event.touches[0];
        pull.current = event.touches.length === 1 && event.currentTarget.scrollTop <= 0 ? { x: t.clientX, y: t.clientY } : null;
      }}
      onTouchCancel={() => { pull.current = null; }}
      onTouchEnd={(event) => {
        const start = pull.current;
        const end = event.changedTouches[0];
        pull.current = null;
        if (start && end && end.clientY - start.y >= 72 && Math.abs(end.clientX - start.x) < 48 && event.currentTarget.scrollTop <= 0) onRefresh();
      }}>
      <div className="browse-inner">
        <header className="browse-header"><h2>{label}</h2></header>
        {search}
        {query.isPending && <p className="browse-note" role="status">Loading stories…</p>}
        {query.isError && !stories.length && <div className="browse-note" role="alert">
          <p>We could not load stories right now.</p>
          <button type="button" className="primary" onClick={() => void query.refetch()}>Try again</button>
        </div>}
        {query.isSuccess && !stories.length && <div className="browse-note">{empty}</div>}
        <div className="story-grid">
          {stories.map((story) => <BrowseStory key={story.id} story={story} read={readIds?.has(story.id)} href={storyHref(story.id, feedHref)} onOpen={(event) => {
            sessionStorage.setItem(positionKey(feedHref), String(scroller.current?.scrollTop ?? 0));
            if (!event.detail && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) sessionStorage.setItem(focusKey(feedHref), story.id);
          }} />)}
        </div>
        <div ref={sentinel} className="sentinel" aria-hidden="true" />
        {isFetchingNextPage && <p className="browse-note" role="status">Loading more…</p>}
        {query.isError && stories.length > 0 && <div className="browse-note" role="alert">
          <p>We could not load more stories right now.</p>
          <button type="button" className="primary" onClick={() => void fetchNextPage()}>Load more</button>
        </div>}
        {query.isSuccess && stories.length > 0 && !hasNextPage && <div className="browse-note browse-end">
          <p>You’re all caught up.</p>
          <button type="button" className="text-button" onClick={() => scroller.current?.scrollTo({ top: 0 })}>Back to the top</button>
        </div>}
      </div>
    </div>
  );
}

function BrowseStory({ story, href, read, onOpen }: { story: StoryCard; href: string; read?: boolean; onOpen: (event: MouseEvent<HTMLAnchorElement>) => void }) {
  return (
    <article className="browse-story" id={`card-${story.id}`} aria-labelledby={`browse-title-${story.id}`}>
      <StoryPhoto url={story.imageUrl} className="browse-photo" />
      <div className="browse-copy">
        <div className="story-kicker"><span className="category-label">{CATEGORY_LABEL[story.category]}</span>{read && <span className="read-mark"><Icon name="check" /> Read</span>}</div>
        <h3 id={`browse-title-${story.id}`}><Link href={href} onClick={onOpen}>{story.title}</Link></h3>
        <p className="brief-label">AI-written brief</p>
        <p className="browse-summary">{story.summary}</p>
        <p className="story-byline"><span>{story.primarySource.name}</span><time dateTime={story.publishedAt}>{timeAgo(story.publishedAt)}</time></p>
      </div>
    </article>
  );
}
