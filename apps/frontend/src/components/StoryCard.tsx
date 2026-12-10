import { useEffect, useEffectEvent, useState } from 'react';
import type { StoryCard as Story } from '@technews/shared';
import { TrySheet } from './TrySheet';
import { WatchSheet } from './WatchSheet';
import { StoryPhoto } from './StoryPhoto';
import { Icon } from './Icon';
import { CATEGORY_LABEL, TRUST_LABEL, coverageText, timeAgo } from '../format';
import { READ_AFTER_MS } from '../history';
import { shareStory } from '../share';
import { externalUrl } from '../externalUrl';

interface Props {
  story: Story;
  onAsk: (story: Story) => void;
  save?: { saved: boolean; toggle: () => void };
  onRead?: (watched: boolean) => void;
  read?: boolean;
}

export function StoryCard({ story, onAsk, save, onRead, read }: Props) {
  const [shareNote, setShareNote] = useState('');
  const [open, setOpen] = useState<'try' | 'watch' | null>(null);
  const tier = story.primarySource.trustTier;
  const sourceUrl = externalUrl(story.primaryUrl);
  const author = story.author?.trim();
  const showAuthor = author && author.toLowerCase() !== story.primarySource.name.toLowerCase();
  const record = useEffectEvent(() => onRead?.(false));
  const tracking = Boolean(onRead);

  useEffect(() => {
    if (!tracking) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(record, READ_AFTER_MS);
    };
    start();
    document.addEventListener('visibilitychange', start);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', start);
    };
  }, [tracking, story.id]);

  return (
    <article className="reader-article" aria-labelledby="reader-headline">
      <header className="reader-head">
        <p className="story-kicker"><span className="category-label">{CATEGORY_LABEL[story.category]}</span>{read && <span className="read-mark"><Icon name="check" /> Read</span>}</p>
        <h2 id="reader-headline" tabIndex={-1}>{story.title}</h2>
        <div className="story-byline">
          <strong>{sourceUrl ? <a className="publisher-link" href={sourceUrl} target="_blank" rel="noopener noreferrer">Read on <span>{story.primarySource.name}</span></a> : story.primarySource.name}</strong>
          {tier !== 'community' && <span className={`trust trust-${tier}`}>{tier === 'official' && <Icon name="check" />}{TRUST_LABEL[tier]}</span>}
          <time dateTime={story.publishedAt}>{timeAgo(story.publishedAt)}</time>
        </div>
        {showAuthor && <p className="reader-author">By {author}</p>}
        <div className="reader-utilities">
          {save && <button type="button" className="secondary with-icon" aria-pressed={save.saved} onClick={save.toggle}><Icon name="save" />{save.saved ? 'Saved' : 'Save'}</button>}
          <button type="button" className="secondary with-icon reader-try" aria-haspopup="dialog" onClick={() => { onRead?.(false); setOpen('try'); }}><Icon name="try" />Try it</button>
          <button type="button" className="secondary with-icon" onClick={() => { void shareStory(story.id, story.title).then(setShareNote); }}><Icon name="share" />Share</button>
        </div>
        {shareNote && <p role="status" className="hint">{shareNote}</p>}
      </header>
      <StoryPhoto url={story.imageUrl} className="reader-photo" priority />
      <div className="reader-body"><p className="brief-label">AI-written brief</p><p className="reader-summary">{story.summary}</p>{story.sourceCount > 1 && <p className="hint">{coverageText(story.sourceCount)}</p>}</div>
      <footer className="reader-actions" aria-label="Story tools">
        <button type="button" className="action" aria-haspopup="dialog" onClick={() => { onRead?.(true); setOpen('watch'); }}><Icon name="watch" />Watch</button>
        <button type="button" className="action" aria-haspopup="dialog" onClick={() => { onRead?.(false); onAsk(story); }}><Icon name="ask" />Ask about this story</button>
      </footer>
      <TrySheet story={story} open={open === 'try'} onClose={() => setOpen(null)} />
      <WatchSheet story={story} open={open === 'watch'} onClose={() => setOpen(null)} />
    </article>
  );
}
