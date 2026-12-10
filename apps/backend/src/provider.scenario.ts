// Run explicitly with a real Gemini key against an isolated staging feed. The in-memory store
// forces a fresh Watch generation, even if the staging database already cached an explainer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ExplainerScript, type FeedResponse } from '@technews/shared';
import { geminiAi } from './ai';
import { getExplainer } from './assist';
import type { AiStory, AssistStore } from './stores';

test('the real provider returns a valid Watch script for a staging story', async () => {
  const base = process.env.TECHNEWS_STAGING_URL;
  const apiKey = process.env.GEMINI_API_KEY;
  assert.ok(base, 'Set TECHNEWS_STAGING_URL to an isolated staging site');
  assert.ok(apiKey, 'Set GEMINI_API_KEY for the provider scenario');

  const response = await fetch(new URL('/api/v1/feed?category=all&limit=20', base));
  assert.equal(response.ok, true, `Staging feed returned ${response.status}`);
  const feed = await response.json() as FeedResponse;
  const selectedId = process.env.TECHNEWS_PROVIDER_STORY_ID;
  const card = selectedId ? feed.data.find((item) => item.id === selectedId) : feed.data[0];
  assert.ok(card, selectedId ? 'Selected story is not on the first staging feed page' : 'Staging feed has no story');
  const story: AiStory = { ...card };
  const responses: unknown[] = [];
  let saved = false;
  const store: AssistStore = {
    story: async () => story,
    stories: async () => [],
    search: async () => [],
    saveExplainer: async () => { saved = true; },
    saveTryGuide: async () => {},
  };
  const provider = geminiAi({
    apiKey,
    model: process.env.GEMINI_MODEL ?? 'gemini-3.1-flash-lite',
    dailyCap: 3,
    redis: { incr: async () => responses.length + 1, expire: async () => 1 } as Parameters<typeof geminiAi>[0]['redis'],
  });
  const explainer = await getExplainer(story.id, {
    store,
    fetchHtml: async () => '',
    ai: { json: async (prompt, schema) => {
      const raw = await provider.json(prompt, schema);
      responses.push(raw);
      return raw;
    } },
  });
  assert.ok(explainer);
  assert.equal(saved, true);
  assert.ok(responses.some((raw) => ExplainerScript.safeParse(raw).success), 'Watch used only its summary fallback; no real provider response passed validation');
  assert.ok(explainer.seconds >= 30 && explainer.seconds <= 60);
});
