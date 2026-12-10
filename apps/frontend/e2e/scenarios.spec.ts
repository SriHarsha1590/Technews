import { expect, test } from '@playwright/test';
import type { StoryCard } from '@technews/shared';

const story: StoryCard = {
  id: '000000000000000000000001',
  title: 'A new tool ships today',
  summary: 'The official release introduces a new developer tool and explains how to use it.',
  tags: ['tools'],
  category: 'tools',
  primaryUrl: 'https://example.com/tool',
  primarySource: { name: 'Example', url: 'https://example.com/tool', trustTier: 'official' },
  imageUrl: null,
  author: null,
  sourceCount: 1,
  publishedAt: new Date().toISOString(),
  tryLinks: [],
};

test('Watch explains an invalid AI result and recovers when the reader retries', async ({ page }) => {
  await page.route('**/api/v1/feed**', (route) => route.fulfill({
    json: { data: [story], meta: { nextCursor: null, servedFrom: 'redis' } },
  }));
  let attempts = 0;
  await page.route('**/api/v1/stories/*/explainer', (route) => {
    attempts++;
    if (attempts === 1) return route.fulfill({
      status: 503,
      json: { error: { code: 'ai_unavailable', message: "The AI's answer didn't pass our checks. Try again." } },
    });
    return route.fulfill({ json: { data: {
      storyId: story.id, imageUrl: null, seconds: 35,
      scenes: [
        { caption: 'A tool arrives', narration: 'The team has released a new developer tool for people to try today.' },
        { caption: 'What it does', narration: 'It helps developers complete a task using a simpler set of steps.' },
        { caption: 'What to watch', narration: 'The official release explains how the tool works and what comes next.' },
      ],
    } } });
  });

  await page.goto('/');
  await page.getByRole('article', { name: story.title }).getByRole('button', { name: 'Watch' }).click();
  const dialog = page.getByRole('dialog', { name: 'Watch' });
  await expect(dialog.getByRole('alert')).toContainText("The AI's answer didn't pass our checks");
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.getByRole('heading', { name: 'A tool arrives' })).toBeVisible();
  expect(attempts).toBe(2);
});

test('digest permission refusal leaves the account setting off', async ({ page }) => {
  await page.addInitScript(() => {
    window.__TECHNEWS_TEST_AUTH__ = { user: { uid: 'test-user', name: 'Test Reader' } };
    localStorage.setItem('welcome:test-user', 'done');
    Object.defineProperty(Notification, 'requestPermission', { value: async () => 'denied' });
  });
  const writes: string[] = [];
  await page.route('**/api/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') writes.push(path);
    const data = path.endsWith('/me') ? { uid: 'test-user', stack: [], digest: { enabled: false, hour: 8, timeZone: 'UTC' } }
      : path.endsWith('/me/stats') ? { read: 0, watched: 0, saved: 0 }
      : path.endsWith('/tags/popular') ? []
      : path.endsWith('/me/capabilities') ? { admin: false }
      : null;
    return route.fulfill({ json: { data } });
  });

  await page.goto('/profile');
  const digest = page.getByRole('region', { name: 'Daily digest' });
  const toggle = digest.getByRole('checkbox', { name: 'Send me a daily digest' });
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(digest.getByRole('status')).toContainText('Notifications are blocked');
  await expect(toggle).not.toBeChecked();
  expect(writes).toEqual([]);
});
