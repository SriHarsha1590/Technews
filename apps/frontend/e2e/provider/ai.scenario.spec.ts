import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import type { FeedResponse } from '@technews/shared';

const { ExplainerScript, TryGuideScript } = createRequire(import.meta.url)('@technews/shared') as typeof import('@technews/shared');

// These calls may generate and persist content, so this suite only runs against isolated staging.
test('one real story produces a valid Watch script, Try guide, and Ask answer', async ({ request }) => {
  const feedResponse = await request.get('/api/v1/feed?category=all&limit=20');
  expect(feedResponse.ok()).toBe(true);
  const feed = (await feedResponse.json()) as FeedResponse;
  const id = process.env.TECHNEWS_PROVIDER_STORY_ID ?? feed.data[0]?.id;
  expect(id).toMatch(/^[a-f0-9]{24}$/);

  const watchResponse = await request.get(`/api/v1/stories/${id}/explainer`);
  expect(watchResponse.ok(), await watchResponse.text()).toBe(true);
  const watch = (await watchResponse.json()) as { data: { storyId: string; scenes: unknown[]; seconds: number } };
  expect(watch.data.storyId).toBe(id);
  expect(ExplainerScript.safeParse({ scenes: watch.data.scenes }).success).toBe(true);
  expect(watch.data.seconds).toBeGreaterThanOrEqual(30);
  expect(watch.data.seconds).toBeLessThanOrEqual(60);

  const guideResponse = await request.get(`/api/v1/stories/${id}/try-guide`);
  expect(guideResponse.ok(), await guideResponse.text()).toBe(true);
  const guide = (await guideResponse.json()) as { data: { storyId: string; steps: unknown[] } };
  expect(guide.data.storyId).toBe(id);
  expect(TryGuideScript.safeParse({ steps: guide.data.steps }).success).toBe(true);

  const askResponse = await request.post('/api/v1/ask', {
    data: { question: 'What happened in this story?', storyIds: [id], focusId: id, history: [] },
  });
  expect(askResponse.ok(), await askResponse.text()).toBe(true);
  const answer = (await askResponse.json()) as { data: { answer: string; storyIds: string[] } };
  expect(answer.data.answer.trim().length).toBeGreaterThan(0);
  expect(answer.data.storyIds).toContain(id);
});
