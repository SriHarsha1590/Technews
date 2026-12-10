import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { StoryCard as Story } from '@technews/shared';
import { fetchStory } from '../api';
import { Link, rememberGuest } from '../router';
import { StoryCard } from './StoryCard';
import { Icon } from './Icon';

interface Props {
  id: string;
  returnTo: string;
  preview?: Story;
  canGoBack: boolean;
  canGoNext: boolean;
  loadingNext: boolean;
  onStep: (delta: -1 | 1) => void;
  onAsk: (story: Story) => void;
  save?: { saved: boolean; toggle: () => void };
  onRead?: (watched: boolean) => void;
  read?: boolean;
}

export function ArticleReader({ id, returnTo, preview, canGoBack, canGoNext, loadingNext, onStep, onAsk, save, onRead, read }: Props) {
  const qc = useQueryClient();
  const valid = /^[a-f0-9]{24}$/.test(id);
  const detail = useQuery({ queryKey: ['story', id], queryFn: () => fetchStory(id), enabled: valid });
  const story = detail.data ?? preview ?? qc.getQueryData<Story>(['story-preview', id]);
  const scroller = useRef<HTMLDivElement>(null);
  const touch = useRef<{ x: number; y: number; atTop: boolean; atBottom: boolean } | null>(null);
  const focusHeadline = useRef(true);

  useLayoutEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [id]);
  useEffect(() => {
    document.title = `${story?.title ?? 'Story'} · TechNews`;
    if (story && focusHeadline.current) {
      focusHeadline.current = false;
      document.getElementById('reader-headline')?.focus({ preventScroll: true });
    }
  }, [id, story]);

  const step = (delta: -1 | 1) => {
    if (loadingNext || (delta === -1 ? !canGoBack : !canGoNext)) return;
    focusHeadline.current = true;
    onStep(delta);
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.target instanceof HTMLElement && event.target.closest('input, select, textarea, [contenteditable], dialog, [popover]')) return;
    if (document.querySelector('dialog[open], [popover]:popover-open')) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    if (delta === -1 ? canGoBack : canGoNext) {
      event.preventDefault();
      step(delta);
    }
  });
  useEffect(() => {
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <section className="reader" aria-label="Article reader">
      <div className="reader-top"><Link className="back" href={returnTo} onClick={rememberGuest}><Icon name="back" />{returnTo.startsWith('/saved') ? 'Back to saved stories' : returnTo.startsWith('/history') ? 'Back to history' : 'Back to feed'}</Link></div>
      <div className="reader-scroll" ref={scroller} tabIndex={0} aria-label="Article content"
        onTouchStart={(event) => {
          const el = event.currentTarget;
          const t = event.touches[0];
          touch.current = event.touches.length === 1 ? {
            x: t.clientX,
            y: t.clientY,
            atTop: el.scrollTop <= 1,
            atBottom: el.scrollHeight - el.clientHeight - el.scrollTop <= 2,
          } : null;
        }}
        onTouchCancel={() => { touch.current = null; }}
        onTouchEnd={(event) => {
          const start = touch.current;
          const end = event.changedTouches[0];
          touch.current = null;
          if (!start || !end || Math.abs(end.clientX - start.x) > 48 || document.querySelector('dialog[open]')) return;
          const dy = end.clientY - start.y;
          if (dy < -64 && start.atBottom) step(1);
          if (dy > 64 && start.atTop) step(-1);
        }}>
        {!valid ? <p className="browse-note" role="alert">Invalid story link.</p>
          : story ? <StoryCard key={id} story={story} onAsk={onAsk} save={save} onRead={onRead} read={read} />
          : detail.isError ? <p className="browse-note" role="alert">This story is unavailable or has expired.</p>
          : <p className="browse-note" role="status">Loading story…</p>}
      </div>
      <nav className="reader-nav" aria-label="Story navigation">
        <button type="button" className="secondary with-icon" onClick={() => step(-1)} disabled={!canGoBack || loadingNext}><Icon name="back" />Previous</button>
        <span className="reader-key-hint" aria-hidden="true"><kbd>↑</kbd> <kbd>↓</kbd></span>
        <button type="button" className="secondary with-icon" onClick={() => step(1)} disabled={!canGoNext || loadingNext}>{loadingNext ? 'Loading…' : 'Next'} <Icon name="next" /></button>
      </nav>
    </section>
  );
}
