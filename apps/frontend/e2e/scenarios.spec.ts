import { expect, test, type Page } from '@playwright/test';
import * as shared from '@technews/shared';
import type { StoryCard } from '@technews/shared';

const { TERMS_VERSION } = (shared as typeof shared & { default?: typeof shared }).default ?? shared;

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

const watchScenes = [
  { caption: 'The release', narration: 'The team released a new developer tool today to help engineers review their projects.' },
  { caption: 'The change', narration: 'Developers can compare build times and find the steps that delay their work.' },
  { caption: 'What comes next', narration: 'The release includes sample projects and a guide for teams planning to upgrade.' },
];

async function openPlayback(page: Page) {
  const imageUrl = 'https://images.example.com/watch.png';
  await page.route(imageUrl, (route) => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFTsAAAAASUVORK5CYII=', 'base64'),
  }));
  await page.route('**/api/v1/stories/*/explainer', (route) => route.fulfill({
    json: { data: { storyId: story.id, imageUrl, seconds: 17, scenes: watchScenes } },
  }));
  await page.route('**/api/v1/stories/*', (route) => route.fulfill({ json: { data: story } }));
  await page.goto(`/story?id=${story.id}`);
  await page.getByRole('button', { name: 'Watch', exact: true }).click();
  const player = page.getByRole('dialog', { name: 'Watch' });
  await expect(player.getByRole('heading', { name: 'The release' })).toBeVisible();
  return player;
}

async function mockStalledSpeech(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        getVoices: () => [],
        cancel: () => {},
        speak: (utterance: SpeechSynthesisUtterance) => {
          document.documentElement.dataset.testVoice = utterance.text;
          document.documentElement.dataset.testVoiceRate = String(utterance.rate);
          utterance.dispatchEvent(new Event('start'));
        },
      },
    });
  });
}

test('Watch moves on when browser narration stops sending playback events', async ({ page }) => {
  await page.clock.install();
  await mockStalledSpeech(page);
  const player = await openPlayback(page);
  await page.clock.runFor(7500);
  await expect(player.getByRole('heading', { name: 'The change' })).toBeVisible({ timeout: 2000 });
  await expect(page.locator('html')).toHaveAttribute('data-test-voice', watchScenes[1].narration);
  await page.clock.runFor(15_000);
  await expect(player.getByRole('button', { name: 'Replay' })).toBeVisible();
});

test('Watch speed and five second controls share the same timeline', async ({ page }) => {
  await page.clock.install();
  await mockStalledSpeech(page);
  const player = await openPlayback(page);
  const position = player.getByRole('slider', { name: 'Playback position' });
  await player.getByRole('button', { name: 'Pause' }).click();
  const start = Number(await position.inputValue());
  const image = player.locator('img');
  await expect(image).toBeVisible();
  const originalTransform = await image.evaluate((element) => getComputedStyle(element).transform);

  await player.getByRole('button', { name: 'Forward 5 seconds' }).click();
  expect(Number(await position.inputValue())).toBeCloseTo(start + 5, 3);
  await expect.poll(() => image.evaluate((element) => getComputedStyle(element).transform)).not.toBe(originalTransform);
  await position.press('ArrowRight');
  expect(Number(await position.inputValue())).toBeCloseTo(start + 10, 3);
  await expect(player.getByRole('heading', { name: 'The change' })).toBeVisible();
  await position.press('ArrowLeft');
  expect(Number(await position.inputValue())).toBeCloseTo(start + 5, 3);
  await player.getByRole('button', { name: 'Back 5 seconds' }).click();
  expect(Number(await position.inputValue())).toBeCloseTo(start, 3);

  const speed = player.getByRole('combobox', { name: 'Playback speed' });
  await expect(speed.getByRole('option')).toHaveText(['0.25×', '0.5×', '0.75×', '1×', '1.25×', '1.5×', '1.75×', '2×']);
  await speed.selectOption('2');
  await player.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-test-voice-rate', '2');
  const resumed = Number(await position.inputValue());
  await page.clock.runFor(1000);
  expect(Number(await position.inputValue()) - resumed).toBeGreaterThan(1.75);
  await expect(player.getByRole('heading', { name: 'The release' })).toBeVisible();
});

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
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await page.getByRole('link', { name: story.title }).click();
  await page.getByRole('article', { name: story.title }).getByRole('button', { name: 'Watch' }).click();
  const dialog = page.getByRole('dialog', { name: 'Watch' });
  await expect(dialog.getByRole('alert')).toContainText("The AI's answer didn't pass our checks");
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.getByRole('heading', { name: 'A tool arrives' })).toBeVisible();
  expect(attempts).toBe(2);
});

test('device notification refusal leaves the account digest schedule intact', async ({ page }) => {
  await page.addInitScript(() => {
    window.__TECHNEWS_TEST_AUTH__ = { user: { uid: 'test-user', name: 'Test Reader' } };
    Object.defineProperty(Notification, 'requestPermission', { value: async () => 'denied' });
  });
  const writes: string[] = [];
  await page.route('**/api/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') writes.push(path);
    const data = path.endsWith('/me') ? {
      uid: 'test-user', stack: [], digest: { enabled: true, hour: 8, timeZone: 'UTC' },
      termsAcceptance: { version: TERMS_VERSION, acceptedAt: '2026-12-10T00:00:00.000Z' }, onboardingCompleted: true,
    }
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
  await digest.getByRole('button', { name: 'Enable on this device' }).click();
  await expect(digest.getByRole('status')).toContainText('Notifications are blocked');
  await expect(toggle).toBeChecked();
  expect(writes).toEqual([]);
});
