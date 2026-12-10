import { useEffect, useMemo, useRef, useState } from 'react';
import { WORDS_PER_SECOND, type ExplainerView } from '@technews/shared';

export const WATCH_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export type WatchRate = typeof WATCH_RATES[number];
const MAX_SPEECH_MS = 9_000;
const SPEECH_GRACE_MS = 1_000;

const speech = typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window
  ? window.speechSynthesis
  : null;

function pickVoice() {
  const english = (speech?.getVoices() ?? []).filter((voice) => voice.lang.toLowerCase().startsWith('en'));
  return english.find((voice) => voice.localService && voice.lang === 'en-US')
    ?? english.find((voice) => voice.localService)
    ?? english.find((voice) => voice.lang === 'en-US')
    ?? english[0];
}

function buildTimeline(scenes: ExplainerView['scenes']) {
  let start = 0;
  return scenes.map(({ narration }) => {
    const words = Array.from(narration.matchAll(/\S+/g), (match) => ({ text: match[0], offset: match.index }));
    const duration = Math.max(3_000, words.length * 1_000 / WORDS_PER_SECOND);
    const entry = { narration, words, start, end: start + duration, duration };
    start = entry.end;
    return entry;
  });
}

type TimedScene = ReturnType<typeof buildTimeline>[number];

function sceneAt(timeline: TimedScene[], time: number) {
  const index = timeline.findIndex((scene) => time < scene.end);
  return index < 0 ? timeline.length - 1 : index;
}

function narrationPart(scene: TimedScene, time: number, rate: WatchRate) {
  const { words, start, end, duration, narration } = scene;
  if (!words.length) return { text: '', end };
  const wordMs = duration / words.length;
  const first = Math.min(words.length - 1, Math.floor((time - start) / wordMs + 0.000001));
  const maxWords = Math.max(1, Math.floor(MAX_SPEECH_MS * rate / wordMs));
  let next = Math.min(words.length, first + maxWords);
  if (next < words.length) {
    // Prefer a phrase break near the limit without creating very short utterances.
    for (let i = next; i > first + Math.ceil(maxWords * 0.65); i--) {
      if (/[.!?,;:]["')\]]?$/.test(words[i - 1].text)) {
        next = i;
        break;
      }
    }
  }
  return { text: narration.slice(words[first].offset, words[next]?.offset).trim(), end: next === words.length ? end : start + next * wordMs };
}

export function useWatchPlayback(scenes: ExplainerView['scenes']) {
  const timeline = useMemo(() => buildTimeline(scenes), [scenes]);
  const duration = timeline.at(-1)?.end ?? 0;
  const cursor = useRef(0);
  const [position, setPosition] = useState(0);
  const [revision, setRevision] = useState(0);
  const [rate, setRate] = useState<WatchRate>(1);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(!speech);
  const [narrationUnavailable, setNarrationUnavailable] = useState(false);
  const scene = sceneAt(timeline, position);
  const ended = position >= duration;

  const seek = (time: number) => {
    const target = Math.max(0, Math.min(duration, time));
    cursor.current = target;
    setPosition(target);
    setRevision((value) => value + 1);
    if (target === duration) setPlaying(false);
  };

  useEffect(() => {
    if (!playing || cursor.current >= duration) return;
    let frame = 0;
    let stopped = false;
    let silent = muted || !speech;
    let utterance: SpeechSynthesisUtterance | undefined;
    let partStart = cursor.current;
    let partEnd = partStart;
    let startedAt = 0;

    function publish(time: number) {
      cursor.current = time;
      setPosition(time);
    }

    function clearSpeech(cancel: boolean) {
      if (!utterance) return;
      utterance.onstart = null;
      utterance.onend = null;
      utterance.onerror = null;
      utterance = undefined;
      if (cancel) speech?.cancel();
    }

    function advance(cancel: boolean) {
      clearSpeech(cancel);
      if (stopped) return;
      publish(partEnd);
      if (partEnd >= duration) {
        setPlaying(false);
        return;
      }
      beginPart();
    }

    function beginPart() {
      const entry = timeline[sceneAt(timeline, cursor.current)];
      partStart = cursor.current;
      const part = silent ? { text: '', end: entry.end } : narrationPart(entry, partStart, rate);
      partEnd = part.end;
      startedAt = performance.now();
      if (!part.text || !speech) return;

      const line = new SpeechSynthesisUtterance(part.text);
      utterance = line;
      line.rate = rate;
      const voice = pickVoice();
      line.lang = voice?.lang ?? 'en-US';
      if (voice) line.voice = voice;
      line.onstart = () => { if (!stopped && utterance === line) setNarrationUnavailable(false); };
      line.onend = () => { if (!stopped && utterance === line) advance(false); };
      const useCaptions = () => {
        if (stopped || utterance !== line) return;
        clearSpeech(false);
        silent = true;
        setNarrationUnavailable(true);
      };
      line.onerror = useCaptions;
      try {
        speech.speak(line);
      } catch {
        useCaptions();
      }
    }

    function tick(now: number) {
      if (stopped || cursor.current >= duration) return;
      const elapsed = Math.max(0, now - startedAt) * rate;
      const estimated = partStart + elapsed;
      if (estimated >= partEnd && (!utterance || elapsed - (partEnd - partStart) >= SPEECH_GRACE_MS * rate)) {
        // Keep captions moving and try the next phrase even if the voice never fires an end event.
        advance(true);
      } else {
        // While a phrase is speaking, keep its caption in view until it ends or reaches the deadline.
        publish(Math.min(estimated, partEnd - 0.001));
      }
      if (cursor.current < duration) frame = requestAnimationFrame(tick);
    }

    beginPart();
    frame = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      clearSpeech(true);
    };
  }, [duration, muted, playing, rate, revision, timeline]);

  return {
    duration, ended, position, scene, playing, rate, setRate, seek,
    progress: duration ? (position - timeline[scene].start) / timeline[scene].duration : 0,
    skip: (ms: number) => seek(cursor.current + ms),
    goToScene: (index: number) => seek(timeline[index].start),
    togglePlay: () => {
      if (ended) {
        seek(0);
        setPlaying(true);
      } else {
        setPlaying(!playing);
      }
    },
    narrationSupported: Boolean(speech),
    muted,
    narrationUnavailable,
    toggleNarration: () => {
      if (!muted && narrationUnavailable) {
        setNarrationUnavailable(false);
        setRevision((value) => value + 1);
      } else {
        setMuted(!muted);
        setNarrationUnavailable(false);
      }
    },
  };
}
