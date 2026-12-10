import { test, expect, type Page, type Route } from '@playwright/test';
import type { FeedResponse, StoryCard } from '@technews/shared';

// Every test mocks the API, so these run without MongoDB, Redis, Temporal or the worker.

const story = (n: number, over: Partial<StoryCard> = {}): StoryCard => ({
  id: n.toString(16).padStart(24, '0'),
  title: `Story number ${n} ships something new`,
  summary: `Summary for story ${n}. `.repeat(6).trim(),
  tags: ['react', 'tooling'],
  category: 'dev',
  primaryUrl: `https://example.com/story-${n}`,
  primarySource: { name: 'GitHub Blog', url: `https://example.com/story-${n}`, trustTier: 'official' },
  imageUrl: null,
  author: 'Jane Doe',
  sourceCount: 3,
  publishedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  tryLinks: [],
  ...over,
});

const page = (data: StoryCard[], nextCursor: string | null = null, latestStoryAt: string | null = null): FeedResponse => ({
  data,
  meta: { nextCursor, servedFrom: 'redis', latestStoryAt },
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('technews:guest', 'yes'));
});

async function openStory(p: Page, headline = /Story number 1/) {
  await p.getByRole('link', { name: headline }).click();
  return p.getByRole('region', { name: 'Article reader' });
}

async function mockFeed(p: Page, handler: (url: URL) => FeedResponse | { status: number }) {
  await p.route('**/api/v1/feed**', async (route: Route) => {
    const result = handler(new URL(route.request().url()));
    if ('status' in result) {
      await route.fulfill({ status: result.status, json: { error: { code: 'internal_error', message: 'Something went wrong' } } });
    } else {
      await route.fulfill({ json: result });
    }
  });
}

test('search suggestions offer a keyword and a keyboard-accessible story', async ({ page: p }) => {
  const match = story(2, { title: 'Kubernetes release notes' });
  await mockFeed(p, (url) => page(url.searchParams.get('q') === 'k8s' ? [match] : [story(1)]));
  await p.route('**/api/v1/publishers', (route) => route.fulfill({ json: { data: ['K8s Weekly'] } }));
  await p.route(`**/api/v1/stories/${match.id}`, (route) => route.fulfill({ json: { data: match } }));
  await p.goto('/');
  await p.getByRole('searchbox', { name: 'Search stories' }).fill('k8s');
  const suggestions = p.getByRole('list', { name: 'Search suggestions' });
  await expect(suggestions.getByRole('button', { name: 'Search for k8s across publishers' })).toBeVisible();
  await suggestions.getByRole('link', { name: match.title }).press('Enter');
  const headline = p.getByRole('heading', { name: match.title });
  await expect(headline).toBeFocused();
});

test('an unsuccessful refresh keeps the last available stories and shows their update time', async ({ page: p }) => {
  const mark = new Date().toISOString();
  let unavailable = false;
  await mockFeed(p, () => unavailable ? { status: 503 } : page([story(1)], null, mark));
  await p.goto('/');
  await expect(p.getByRole('link', { name: /Story number 1/ })).toBeVisible();
  unavailable = true;
  await p.getByRole('button', { name: 'Refresh stories' }).click();
  const notice = p.getByRole('status').filter({ hasText: 'Showing the last available stories' });
  await expect(notice.locator('time')).toHaveAttribute('datetime', mark);
  await expect(p.getByRole('link', { name: /Story number 1/ })).toBeVisible();
});

test('returning from an article restores focus to the story link', async ({ page: p }) => {
  const item = story(1);
  await mockFeed(p, () => page([item]));
  await p.route(`**/api/v1/stories/${item.id}`, (route) => route.fulfill({ json: { data: item } }));
  await p.goto('/');
  const link = p.getByRole('link', { name: item.title });
  await link.press('Enter');
  await expect(p.getByRole('heading', { name: item.title })).toBeFocused();
  await p.getByRole('link', { name: 'Back to feed' }).press('Enter');
  await expect(link).toBeFocused();
});

async function swipe(p: Page, startY: number, endY: number) {
  const input = await p.context().newCDPSession(p);
  const x = Math.round(p.viewportSize()!.width / 2);
  try {
    await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: startY }] });
    for (const fraction of [0.33, 0.66, 1]) {
      await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: Math.round(startY + (endY - startY) * fraction) }] });
    }
    await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await input.detach();
  }
}

test('the full news brief is readable in the feed with publisher attribution in the reader', async ({ page: p }) => {
  const summary = 'The company released a developer toolkit that shows where software builds spend the most time. It adds a timeline of build steps and compares the latest run with an earlier one. Teams can use that comparison to spot slow tasks and confirm whether a change improved build time. The release also includes migration instructions and a sample project for teams evaluating the new tools.';
  await mockFeed(p, () => page([story(1, { summary })]));
  await p.goto('/');

  const brief = p.getByRole('article').getByText(summary, { exact: true });
  await expect(brief).toBeVisible();
  await expect(p.getByRole('article').getByText('AI-written brief')).toBeVisible();
  expect(await brief.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);
  await expect(p).toHaveURL(/\/$/);
  const reader = await openStory(p);
  const card = reader.getByRole('article', { name: 'Story number 1 ships something new' });
  const link = card.getByRole('link', { name: 'Read on GitHub Blog' });
  await expect(card.getByText('AI-written brief')).toBeVisible();
  await expect(card.getByText(summary, { exact: true })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Read original' })).toHaveCount(0);
  await expect(link).toHaveAttribute('href', 'https://example.com/story-1');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noopener/);
  await expect(card.getByText('Official source')).toBeVisible();
  await expect(card.getByText('Covered by 3 sources')).toBeVisible();
  await expect(card.getByText('2h ago')).toBeVisible();
});

test('reader shows an author, removes the repeated Community badge and collapses broken photos', async ({ page: p }) => {
  await p.route('https://images.example.com/**', (route) => route.fulfill({ status: 404 }));
  await mockFeed(p, () => page([story(1, {
    imageUrl: 'https://images.example.com/hero.jpg',
    primarySource: { name: 'DEV Community', url: 'https://example.com/story-1', trustTier: 'community' },
  }), story(2, { author: null })]));
  await p.goto('/');

  const reader = await openStory(p);
  const first = reader.getByRole('article', { name: 'Story number 1 ships something new' });
  await expect(first.getByText('By Jane Doe')).toBeVisible();
  await expect(first.getByText('DEV Community', { exact: true })).toBeVisible();
  await expect(first.getByText('Community', { exact: true })).toHaveCount(0);
  await expect(first.locator('img')).toHaveCount(0);
  await reader.getByRole('button', { name: 'Next' }).click();
  await expect(reader.getByRole('heading', { name: /Story number 2/ })).toBeVisible();
  await expect(reader.getByText('By GitHub Blog')).toHaveCount(0);
});

test('the card fits the screen with nothing cut off on the right', async ({ page: p }) => {
  await mockFeed(p, () => page([story(1)]));
  await p.goto('/');
  const card = p.getByRole('article').first();
  await expect(card).toBeVisible();
  const viewport = p.viewportSize()!;
  for (const el of [card, card.getByText('2h ago'), card.getByRole('link')]) {
    const box = (await el.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  }
});

test('long phone cards keep the main actions in view', async ({ page: p }) => {
  test.skip((p.viewportSize()?.width ?? 0) > 520, 'Phone layout only');
  await p.setViewportSize({ width: 393, height: 650 });
  await p.route('https://images.example.com/**', (route) => route.fulfill({ status: 404 }));
  await mockFeed(p, () => page([story(1, {
    imageUrl: 'https://images.example.com/hero.jpg',
    summary: 'This story explains a software release and how developers can use it. '.repeat(18),
  })]));
  await p.goto('/');
  const card = (await openStory(p)).getByRole('article');
  await expect(card).toBeVisible();
  const viewport = p.viewportSize()!;
  for (const name of ['Try it', 'Watch', 'Ask about this story']) {
    const box = (await card.getByRole('button', { name, exact: true }).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  }
});

test('signed-out header fits phone and desktop without clipping or wrapping', async ({ page: p }) => {
  const mobile = (p.viewportSize()?.width ?? 0) <= 520;
  await p.setViewportSize(mobile ? { width: 320, height: 640 } : { width: 1440, height: 900 });
  await p.addInitScript(() => { window.__TECHNEWS_TEST_AUTH__ = { user: null }; });
  await mockFeed(p, () => page([story(1)]));
  await p.goto('/');
  const viewport = p.viewportSize()!;
  for (const control of [p.getByRole('button', { name: 'Refresh stories' }), p.getByRole('button', { name: 'Ask the feed' }), p.getByRole('link', { name: 'Sign in' })]) {
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  }
  const signIn = (await p.getByRole('link', { name: 'Sign in' }).boundingBox())!;
  expect(signIn.height).toBeLessThanOrEqual(42);
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
});

test('Try it works on every card: AI steps without links, then the source article', async ({ page: p }) => {
  await mockFeed(p, () => page([story(1)]));
  await p.route('**/api/v1/stories/*/try-guide', (route) =>
    route.fulfill({ json: { data: { storyId: story(1).id, steps: ['Install the CLI from the official docs.', 'Run the first example.'] } } }),
  );
  await p.goto('/');
  const card = (await openStory(p)).getByRole('article');
  for (const name of ['Try it', 'Watch', 'Ask about this story']) await expect(card.getByRole('button', { name, exact: true })).toBeEnabled();

  await card.getByRole('button', { name: 'Try it' }).click();
  const sheet = p.getByRole('dialog', { name: 'Try it' });
  await expect(sheet.getByRole('listitem')).toHaveText(['Install the CLI from the official docs.', 'Run the first example.']);
  await expect(sheet.getByLabel('Verified links')).toHaveCount(0);
  const links = sheet.getByRole('link');
  await expect(links).toHaveCount(1); // only the source: AI steps never become links
  await expect(links).toHaveAttribute('href', 'https://example.com/story-1');
  await expect(links).toContainText('Read on GitHub Blog');
});

test('Watch plays a short narrated explainer with captions and closes with Escape', async ({ page: p }) => {
  await mockFeed(p, () => page([story(1)]));
  const narration = 'word '.repeat(20).trim();
  await p.route('**/api/v1/stories/*/explainer', (route) =>
    route.fulfill({
      json: {
        data: {
          storyId: story(1).id, imageUrl: null, seconds: 33,
          scenes: [{ caption: 'What happened', narration }, { caption: 'Why it matters', narration }, { caption: 'What next', narration }],
        },
      },
    }),
  );
  await p.goto('/');
  await openStory(p);
  await p.getByRole('button', { name: 'Watch' }).click();

  const sheet = p.getByRole('dialog', { name: 'Watch' });
  await expect(sheet.getByRole('heading', { name: 'What happened' })).toBeVisible();
  await expect(sheet.getByText(/0:\d\d \/ 0:2\d/)).toBeVisible();
  await sheet.getByRole('button', { name: 'Next scene' }).click();
  await expect(sheet.getByRole('heading', { name: 'Why it matters' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Pause' }).click();
  await expect(sheet.getByRole('button', { name: 'Play' })).toBeVisible();

  await p.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});

test('Ask sends only the cards on screen and shows which ones the answer used', async ({ page: p }) => {
  await mockFeed(p, () => page([story(1), story(2, { title: 'A security patch for routers' })]));
  let sent: any;
  await p.route('**/api/v1/ask', async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ json: { data: { answer: 'Patch your routers.\n- Update today', storyIds: [story(2).id] } } });
  });
  await p.goto('/');
  await (await openStory(p, /A security patch for routers/)).getByRole('button', { name: 'Ask about this story' }).click();

  const panel = p.getByRole('dialog', { name: 'Ask' });
  await expect(panel.getByText("Answers come from this week's news")).toBeVisible();
  await expect(panel.getByText('A security patch for routers')).toBeVisible(); // focus chip
  await panel.getByLabel('Your question').fill('Do I need to patch anything?');
  await panel.getByLabel('Your question').press('Enter');

  await expect(panel.getByText('Patch your routers.')).toBeVisible();
  await expect(panel.getByText('Update today')).toBeVisible(); // a lone "- " line renders as a sentence, not a list
  expect(sent.storyIds).toEqual([story(2).id, story(1).id]);
  expect(sent.focusId).toBe(story(2).id);
  expect(sent.question).toBe('Do I need to patch anything?');

  await panel.getByRole('button', { name: 'A security patch for routers' }).click(); // cited story
  await expect(panel).toBeHidden();
});

test('Try it opens the verified links, most direct first, and closes with Escape', async ({ page: p }) => {
  const checkedAt = new Date(Date.now() - 3 * 3_600_000).toISOString();
  await mockFeed(p, () =>
    page([
      story(1, {
        title: 'OpenAI releases Astra 6',
        tryLinks: [
          { type: 'docs', url: 'https://platform.openai.com/docs/astra', domain: 'platform.openai.com', checkedAt },
          { type: 'playground', url: 'https://platform.openai.com/playground', domain: 'platform.openai.com', checkedAt },
        ],
      }),
    ]),
  );
  await p.route('**/api/v1/stories/*/try-guide', (route) => route.fulfill({ json: { data: { storyId: story(1).id, steps: [] } } }));
  await p.goto('/');
  await openStory(p, /OpenAI releases Astra 6/);
  await p.getByRole('button', { name: 'Try it' }).click();

  const sheet = p.getByRole('dialog', { name: 'Try it' });
  await expect(sheet).toBeVisible();
  const links = sheet.getByLabel('Verified links').getByRole('link');
  await expect(links).toHaveCount(2);
  await expect(links.nth(0)).toContainText('Try it online');
  await expect(links.nth(0)).toHaveAttribute('href', 'https://platform.openai.com/playground');
  await expect(links.nth(0)).toHaveAttribute('rel', /noopener/);
  await expect(links.nth(1)).toContainText('Read the docs');
  await expect(sheet.getByText('Opens platform.openai.com').first()).toBeVisible();
  await expect(sheet.getByText('Link checked 3h ago').first()).toBeVisible();

  await p.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await p.getByRole('button', { name: 'Try it' }).click();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toBeHidden();
});

test('loads the next page when scrolling near the end, then says all caught up', async ({ page: p }) => {
  const cursors: (string | null)[] = [];
  await mockFeed(p, (url) => {
    const cursor = url.searchParams.get('cursor');
    cursors.push(cursor);
    return cursor === 'page2' ? page([story(3), story(4)]) : page([story(1), story(2)], 'page2');
  });
  await p.goto('/');
  await expect(p.getByRole('heading', { name: /Story number 1/ })).toBeVisible();

  await p.getByLabel('Latest stories', { exact: true }).evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await expect(p.getByRole('heading', { name: /Story number 4/ })).toBeAttached();
  await expect(p.getByText('You’re all caught up.')).toBeAttached();
  expect(cursors).toContain('page2');
});

test('switching category loads its stories and supports browser back', async ({ page: p }) => {
  await mockFeed(p, (url) =>
    url.searchParams.get('category') === 'ai'
      ? page([story(7, { title: 'A new open model for coding', category: 'ai' })])
      : page([story(1)]),
  );
  await p.goto('/');
  await p.getByRole('button', { name: 'AI', exact: true }).click();

  await expect(p.getByRole('heading', { name: 'A new open model for coding' })).toBeVisible();
  await expect(p.getByRole('button', { name: 'AI', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(p).toHaveURL(/\?category=ai$/);

  await p.goBack();
  await expect(p.getByRole('heading', { name: 'Latest stories' })).toBeVisible();
  await expect(p.getByRole('link', { name: /Story number 1/ })).toBeVisible();
});

test('a guest can search, filter by publisher and return to the same results', async ({ page: p }) => {
  const match = story(42, { title: 'A new Rust profiler' });
  await p.route('**/api/v1/publishers', (route) => route.fulfill({ json: { data: ['Ars Technica', 'GitHub Blog'] } }));
  await mockFeed(p, (url) => {
    if (!url.searchParams.get('q')) return page([story(1)]);
    return page(url.searchParams.get('category') === 'dev' && url.searchParams.get('publisher') === 'Ars Technica' ? [match] : []);
  });
  await p.goto('/?category=dev');
  await expect(p.getByRole('link', { name: /Story number 1/ })).toBeVisible();
  await p.getByRole('searchbox', { name: 'Search stories' }).fill('Rust');
  await p.getByRole('button', { name: 'Search', exact: true }).click();
  await p.getByLabel('Publisher', { exact: true }).selectOption('Ars Technica');
  const destination = new URL(p.url());
  expect(destination.searchParams.get('q')).toBe('Rust');
  expect(destination.searchParams.get('publisher')).toBe('Ars Technica');
  const reader = await openStory(p, /A new Rust profiler/);
  await expect(reader.getByRole('heading', { name: 'A new Rust profiler' })).toBeVisible();
  await reader.getByRole('link', { name: 'Back to feed' }).click();
  await expect(p).toHaveURL(destination.href);
  await expect(p.getByRole('searchbox', { name: 'Search stories' })).toHaveValue('Rust');
  await expect(p.getByRole('link', { name: 'A new Rust profiler' })).toBeVisible();
});

test('a new keyword search finds stories across publishers', async ({ page: p }) => {
  const match = story(43, { title: 'NVIDIA announces new GPU tools' });
  await p.route('**/api/v1/publishers', (route) => route.fulfill({ json: { data: ['Ars Technica', 'NVIDIA Blog'] } }));
  await mockFeed(p, (url) => page(url.searchParams.get('q') === 'nvdia' && !url.searchParams.has('publisher') ? [match] : []));
  await p.goto('/?publisher=Ars+Technica');
  await expect(p.getByLabel('Publisher', { exact: true })).toHaveValue('Ars Technica');
  await p.getByRole('searchbox', { name: 'Search stories' }).fill('nvdia');
  await p.getByRole('button', { name: 'Search', exact: true }).click();
  expect(new URL(p.url()).searchParams.has('publisher')).toBe(false);
  await expect(p.getByRole('link', { name: match.title })).toBeVisible();

  await p.getByRole('searchbox', { name: 'Search stories' }).fill('nvidia');
  await p.getByRole('button', { name: 'Search for nvidia across publishers' }).click();
  const suggestion = new URL(p.url());
  expect(suggestion.searchParams.get('q')).toBe('nvidia');
  expect(suggestion.searchParams.has('publisher')).toBe(false);
});

test('reader refresh loads published stories without starting the pipeline', async ({ page: p }) => {
  let published = 1;
  let pipelineCalls = 0;
  await mockFeed(p, () => page([story(published)]));
  await p.route('**/api/v1/refresh', (route) => {
    pipelineCalls++;
    return route.fulfill({ status: 500 });
  });
  await p.goto('/');
  await expect(p.getByRole('heading', { name: /Story number 1/ })).toBeVisible();

  published = 2;
  await p.keyboard.press('r');
  await expect(p.getByRole('heading', { name: /Story number 2/ })).toBeVisible();
  await expect(p.getByText('Latest stories loaded.')).toBeVisible();

  await p.getByRole('button', { name: 'Refresh stories' }).click();
  await expect(p.getByText('You’re up to date.')).toBeVisible();
  published = 3;
  await p.reload();
  await expect(p.getByRole('heading', { name: /Story number 3/ })).toBeVisible();
  expect(pipelineCalls).toBe(0);
});

test('phone gestures refresh the feed and move between articles', async ({ page: p }, info) => {
  test.skip(info.project.name !== 'mobile', 'Uses a touch device');
  let updated = false;
  await mockFeed(p, () => page(updated ? [story(3), story(2)] : [story(1), story(2)]));
  await p.goto('/');
  await expect(p.getByRole('heading', { name: /Story number 1/ })).toBeVisible();
  updated = true;
  await swipe(p, 180, 325);
  await expect(p.getByRole('heading', { name: /Story number 3/ })).toBeVisible();
  await openStory(p, /Story number 3/);
  await swipe(p, 440, 286);
  await expect(p.getByRole('heading', { name: /Story number 2/ })).toBeVisible();
  await swipe(p, 260, 420);
  await expect(p.getByRole('heading', { name: /Story number 3/ })).toBeVisible();
});

test('article shortcuts preserve the browse category and scroll position', async ({ page: p }) => {
  await mockFeed(p, () => page(Array.from({ length: 22 }, (_, n) => story(n + 1))));
  await p.goto('/?category=dev');
  const feed = p.getByLabel('Dev stories', { exact: true });
  const headline = p.getByRole('link', { name: /Story number 13 ships/ });
  await headline.scrollIntoViewIfNeeded();
  await headline.click();
  const reader = p.getByRole('region', { name: 'Article reader' });
  await reader.getByRole('heading', { name: /Story number 13 ships/ }).focus();
  await p.keyboard.press('ArrowDown');
  await expect(reader.getByRole('heading', { name: /Story number 14 ships/ })).toBeVisible();
  await p.keyboard.press('ArrowUp');
  await expect(reader.getByRole('heading', { name: /Story number 13 ships/ })).toBeVisible();
  await reader.getByRole('link', { name: 'Back to feed' }).click();
  await expect(p).toHaveURL(/\?category=dev$/);
  await expect.poll(() => feed.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect(headline).toBeInViewport();
});

test('scheduled publications show a dismissible notice without interrupting the open story', async ({ page: p }) => {
  await p.clock.install();
  let phase = 0;
  let calls = 0;
  const first = '2026-12-10T04:00:00.000Z';
  const second = '2026-12-10T04:05:00.000Z';
  const third = '2026-12-10T04:10:00.000Z';
  await mockFeed(p, () => {
    calls++;
    return phase === 0 ? page([story(1), story(2)], null, first)
      : phase === 1 ? page([story(2), story(1)], null, first)
      : phase === 2 ? page([story(3), story(2), story(1)], null, second)
      : page([story(4), story(3), story(2), story(1)], null, third);
  });
  await p.goto('/?category=dev');
  await openStory(p);
  await expect.poll(() => calls).toBeGreaterThanOrEqual(2);
  const notice = p.getByRole('button', { name: 'New stories available' });
  const tick = async () => {
    const before = calls;
    await p.clock.fastForward(61_000);
    await expect.poll(() => calls).toBeGreaterThan(before);
  };

  phase = 1;
  await tick();
  await expect(notice).toHaveCount(0);
  phase = 2;
  await tick();
  await expect(notice).toBeVisible();
  await expect(p.getByRole('heading', { name: /Story number 1 ships/ })).toBeVisible();
  await p.getByRole('button', { name: 'Dismiss new stories notice' }).click();
  await tick();
  await expect(notice).toHaveCount(0);

  phase = 3;
  await tick();
  await notice.click();
  await expect(p).toHaveURL(/\?category=dev$/);
  await expect(p.getByRole('heading', { name: /Story number 4 ships/ })).toBeVisible();
});

test('appearance selection is remembered on this device', async ({ page: p }) => {
  await p.goto('/settings');
  const theme = p.getByLabel('Color theme');
  await theme.selectOption('dark');
  await p.reload();
  await expect(theme).toHaveValue('dark');
  await expect(p.locator('html')).toHaveCSS('color-scheme', 'dark');
});

test('opening a shared link restores the category', async ({ page: p }) => {
  await mockFeed(p, (url) => page([story(1, { title: `Feed was ${url.searchParams.get('category')}` })]));
  await p.goto('/?category=security');
  await expect(p.getByRole('heading', { name: 'Feed was security' })).toBeVisible();
});

test('browser title follows the current feed view', async ({ page: p }) => {
  await mockFeed(p, () => page([story(1)]));
  await p.goto('/?category=ai');
  await expect(p).toHaveTitle('AI stories · TechNews');
  await p.getByRole('button', { name: 'Tools', exact: true }).click();
  await expect(p).toHaveTitle('Tools stories · TechNews');
});

test('a shared story uses its headline as the browser title', async ({ page: p }) => {
  await p.route('**/api/v1/stories/*', (route) => route.fulfill({ json: { data: story(1) } }));
  await p.goto(`/story?id=${story(1).id}`);
  await expect(p).toHaveTitle('Story number 1 ships something new · TechNews');
});

test('empty category explains when stories will appear', async ({ page: p }) => {
  await mockFeed(p, () => page([]));
  await p.goto('/?category=research');
  await expect(p.getByText('No stories here yet. The news feed checks sources every five minutes.')).toBeVisible();
});

test('server error shows what happened and recovers with Try again', async ({ page: p }) => {
  let calls = 0;
  await mockFeed(p, () => (++calls <= 2 ? { status: 500 } : page([story(1)]))); // the app retries once by itself
  await p.goto('/');

  await expect(p.getByRole('alert')).toContainText('We could not load stories right now.');
  await p.getByRole('button', { name: 'Try again' }).click();
  await expect(p.getByRole('heading', { name: /Story number 1/ })).toBeVisible();
});
