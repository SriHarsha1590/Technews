import { expect, test } from '@playwright/test';
import type { FeedResponse, StoryDetail } from '@technews/shared';

// GET-only checks: safe to run against the public deployment after each release.
test('site uses a production build in a secure browser context', async ({ page }) => {
  const response = await page.goto('/');
  expect(response?.ok()).toBe(true);
  const html = await response!.text();
  expect(html).not.toContain('/@vite/client');
  expect(html).not.toContain('/src/main.tsx');
  expect(await page.evaluate(() => isSecureContext)).toBe(true);
  expect(await page.evaluate(() => 'serviceWorker' in navigator)).toBe(true);
});

test('deployed build matches the tested commit', async ({ request }) => {
  const expected = process.env.TECHNEWS_EXPECTED_SHA;
  expect(expected).toMatch(/^[a-f0-9]{40}$/);
  const response = await request.get('/release.json');
  expect(response.ok()).toBe(true);
  expect(await response.json()).toEqual({ sha: expected });
});

test('feed, story detail, categories, and reader controls are available', async ({ page, request }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await expect(page.getByRole('article').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh stories' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ask the feed' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'AI', exact: true })).toBeVisible();

  const health = await request.get('/api/v1/health');
  expect(health.ok()).toBe(true);
  expect(await health.json()).toMatchObject({ mongo: true, redis: true });

  const feedResponse = await request.get('/api/v1/feed?category=all&limit=20');
  expect(feedResponse.ok()).toBe(true);
  const feed = (await feedResponse.json()) as FeedResponse;
  expect(feed.data.length).toBeGreaterThan(0);
  expect(feed.data[0].id).toMatch(/^[a-f0-9]{24}$/);
  expect(feed.data[0].summary.trim().length).toBeGreaterThan(0);

  const storyResponse = await request.get(`/api/v1/stories/${feed.data[0].id}`);
  expect(storyResponse.ok()).toBe(true);
  const detail = (await storyResponse.json()) as { data: StoryDetail };
  expect(detail.data.id).toBe(feed.data[0].id);

  if (feed.meta.nextCursor) {
    const next = await request.get(`/api/v1/feed?category=all&limit=20&cursor=${encodeURIComponent(feed.meta.nextCursor)}`);
    expect(next.ok()).toBe(true);
    expect(((await next.json()) as FeedResponse).data.length).toBeGreaterThan(0);
  }
});

test('mobile and desktop feed fit the viewport', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await expect(page.getByRole('article').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
