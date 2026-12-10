import { useEffect, useEffectEvent, useId, useRef, useState, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ExplainerView, StoryCard } from '@technews/shared';
import { fetchExplainer } from '../api';
import { useWatchPlayback, WATCH_RATES, type WatchRate } from '../watchPlayback';
import { CATEGORY_LABEL } from '../format';
import { Icon } from './Icon';
import { Sheet, SheetHeader } from './Sheet';

interface Props {
  story: StoryCard;
  open: boolean;
  onClose: () => void;
}

/** Watch: a 30-60 second narrated slideshow. Mounted only while open, so closing always stops the voice. */
export function WatchSheet({ story, open, onClose }: Props) {
  const titleId = useId();
  return (
    <Sheet open={open} onClose={onClose} labelledBy={titleId} className="sheet-watch">
      <SheetHeader id={titleId} title="Watch" subtitle={story.title} onClose={onClose} />
      {open && <Player story={story} />}
    </Sheet>
  );
}

function Player({ story }: { story: StoryCard }) {
  const q = useQuery({ queryKey: ['explainer', story.id], queryFn: () => fetchExplainer(story.id), staleTime: Infinity, retry: false });

  if (q.isPending) {
    return (
      <div className="player player-wait" role="status">
        <span className="spinner" aria-hidden="true" />
        <p>Preparing the narrated explainer…</p>
      </div>
    );
  }
  if (q.isError) {
    return (
      <div className="player player-wait" role="alert">
        <p>{q.error.message}</p>
        <button type="button" className="primary" onClick={() => void q.refetch()}>
          Try again
        </button>
      </div>
    );
  }
  return <Playback explainer={q.data} story={story} />;
}

const SEEK_MS = 5_000;
const clock = (ms: number) => {
  const seconds = Math.floor(ms / 1_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

function Playback({ explainer, story }: { explainer: ExplainerView; story: StoryCard }) {
  const { scenes } = explainer;
  const playback = useWatchPlayback(scenes);
  const { scene, playing, progress, position, duration, ended } = playback;
  const [imageOk, setImageOk] = useState(Boolean(explainer.imageUrl));
  const player = useRef<HTMLDivElement>(null);
  const handleSeekKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!player.current?.closest('dialog')?.open) return;
    if (event.target instanceof HTMLElement && event.target.closest('select, textarea, input:not([type="range"]), [contenteditable]')) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    playback.skip(event.key === 'ArrowLeft' ? -SEEK_MS : SEEK_MS);
  });

  useEffect(() => {
    window.addEventListener('keydown', handleSeekKey);
    return () => window.removeEventListener('keydown', handleSeekKey);
  }, []);

  const current = scenes[scene];
  return (
    <div className="player" ref={player}>
      <div className="player-stage" aria-live="polite">
        {imageOk && explainer.imageUrl ? (
          <img
            className={`player-image kb-${scene % 3}`}
            style={{ '--scene-progress': progress } as CSSProperties}
            src={explainer.imageUrl}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setImageOk(false)}
          />
        ) : (
          <div className={`player-fallback cat-${story.category}`} aria-hidden="true">
            <span>{CATEGORY_LABEL[story.category]}</span>
          </div>
        )}
        <div className="player-shade" aria-hidden="true" />

        <div className="player-bars" aria-hidden="true">
          {scenes.map((_, i) => (
            <span key={i}>
              <i style={{ transform: `scaleX(${i < scene ? 1 : i === scene ? progress : 0})` }} />
            </span>
          ))}
        </div>
        <p className="player-brand">
          <span>TechNews</span> · {story.primarySource.name}
        </p>

        <div className="player-text">
          <h4 key={`c${scene}`} className="player-caption">
            {current.caption}
          </h4>
          <p key={`n${scene}`} className="player-subtitle">
            {current.narration}
          </p>
        </div>
      </div>

      <input
        className="player-seek"
        aria-label="Playback position"
        aria-valuetext={`${clock(position)} of ${clock(duration)}`}
        type="range" min={0} max={duration / 1_000} step="any" value={position / 1_000}
        onChange={(event) => playback.seek(event.target.valueAsNumber * 1_000)}
      />
      <div className="player-controls">
        <button type="button" className="icon-button" aria-label="Previous scene" onClick={() => playback.goToScene(scene - 1)} disabled={scene === 0}>
          <Icon name="prev" />
        </button>
        <button type="button" className="icon-button player-skip" aria-label="Back 5 seconds" aria-keyshortcuts="ArrowLeft" title="Back 5 seconds (←)" disabled={position <= 0} onClick={() => playback.skip(-SEEK_MS)}>−5s</button>
        <button type="button" className="play-button" aria-label={ended ? 'Replay' : playing ? 'Pause' : 'Play'} onClick={playback.togglePlay}>
          <Icon name={ended ? 'replay' : playing ? 'pause' : 'play'} size={20} />
        </button>
        <button type="button" className="icon-button player-skip" aria-label="Forward 5 seconds" aria-keyshortcuts="ArrowRight" title="Forward 5 seconds (→)" disabled={ended} onClick={() => playback.skip(SEEK_MS)}>+5s</button>
        <button type="button" className="icon-button" aria-label="Next scene" onClick={() => playback.goToScene(scene + 1)} disabled={scene === scenes.length - 1}>
          <Icon name="next" />
        </button>
      </div>
      <div className="player-settings">
        <span className="player-time">{clock(position)} / {clock(duration)}</span>
        <label className="player-speed">
          <span>Speed</span>
          <select aria-label="Playback speed" value={playback.rate} onChange={(event) => playback.setRate(Number(event.target.value) as WatchRate)}>
            {WATCH_RATES.map((rate) => <option key={rate} value={rate}>{rate}×</option>)}
          </select>
        </label>
        {playback.narrationSupported && (
          <button type="button" className="icon-button" aria-label={playback.muted || playback.narrationUnavailable ? 'Turn narration on' : 'Mute narration'} onClick={playback.toggleNarration}>
            <Icon name={playback.muted || playback.narrationUnavailable ? 'muted' : 'sound'} />
          </button>
        )}
      </div>
      {playback.narrationUnavailable && <p className="sheet-note" role="status">Narration is unavailable. Captions will continue.</p>}
      <p className="sheet-note">Script written by AI from the article, read by your device's voice.</p>
    </div>
  );
}
