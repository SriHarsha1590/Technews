import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AiStory, AssistStore } from './stores';
import { ask, getExplainer, getTryGuide } from './assist';

test('concurrent first views of the same guide share generation', async () => {
  const story: AiStory = {
    id: '000000000000000000000001', title: 'Test tool', summary: 'A new tool is available', tags: [], category: 'tools',
    primaryUrl: 'https://example.com', primarySource: { name: 'Example', url: 'https://example.com', trustTier: 'official' },
    imageUrl: null, author: null, sourceCount: 1, publishedAt: new Date().toISOString(), tryLinks: [],
  };
  let calls = 0;
  const store: AssistStore = {
    story: async () => story, stories: async () => [], search: async () => [],
    saveExplainer: async () => {}, saveTryGuide: async () => {},
  };
  const deps = { store, fetchHtml: async () => '', ai: { json: async () => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return { steps: ['Open the official tool.', 'Try the first example.'] };
  } } };
  const [a, b] = await Promise.all([getTryGuide(story.id, deps), getTryGuide(story.id, deps)]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
});

test('Watch rejects two invalid AI scripts without saving an unusable explainer', async () => {
  const story: AiStory = {
    id: '000000000000000000000001', title: 'Test tool', summary: 'A new tool is available', tags: [], category: 'tools',
    primaryUrl: 'https://example.com', primarySource: { name: 'Example', url: 'https://example.com', trustTier: 'official' },
    imageUrl: null, author: null, sourceCount: 1, publishedAt: new Date().toISOString(), tryLinks: [],
  };
  let attempts = 0;
  let saves = 0;
  const store: AssistStore = {
    story: async () => story, stories: async () => [], search: async () => [],
    saveExplainer: async () => { saves++; }, saveTryGuide: async () => {},
  };
  await assert.rejects(getExplainer(story.id, {
    store, fetchHtml: async () => '', ai: { json: async () => {
      attempts++;
      return { scenes: [{ caption: 'Too short', narration: 'This script is invalid.' }] };
    } },
  }), /didn't pass our checks/);
  assert.equal(attempts, 2);
  assert.equal(saves, 0);
});

test('Watch uses the published summary without caching it when AI script validation fails', async () => {
  const summary = 'The company published a detailed account of its new developer tool and explained how teams can use the release in everyday work. '.repeat(5).trim();
  const story: AiStory = {
    id: '000000000000000000000003', title: 'New developer tool', summary, tags: [], category: 'tools',
    primaryUrl: 'https://example.com/tool', primarySource: { name: 'Example', url: 'https://example.com', trustTier: 'official' },
    imageUrl: null, author: null, sourceCount: 1, publishedAt: new Date().toISOString(), tryLinks: [],
  };
  let saved: { scenes: { caption: string; narration: string }[] } | undefined;
  const store: AssistStore = {
    story: async () => story, stories: async () => [], search: async () => [],
    saveExplainer: async (_id, value) => { saved = value; }, saveTryGuide: async () => {},
  };
  const result = await getExplainer(story.id, {
    store, fetchHtml: async () => '', ai: { json: async () => ({ scenes: [] }) },
  });
  assert.ok(result);
  assert.ok(result.seconds >= 30 && result.seconds <= 60);
  assert.ok(result.scenes.length >= 3 && result.scenes.length <= 6);
  assert.equal(result.scenes.map((s) => s.narration).join(' '), summary);
  assert.equal(saved, undefined);
});

test('Ask can cite a searched story beyond the loaded feed', async () => {
  const visible: AiStory = {
    id: '000000000000000000000001', title: 'Visible story', summary: 'A release', tags: [], category: 'tools',
    primaryUrl: 'https://example.com/visible', primarySource: { name: 'Example', url: 'https://example.com', trustTier: 'official' },
    imageUrl: null, author: null, sourceCount: 1, publishedAt: new Date().toISOString(), tryLinks: [],
  };
  const found: AiStory = { ...visible, id: '000000000000000000000002', title: 'Searched story', primaryUrl: 'https://example.com/found' };
  let searched = '';
  const store: AssistStore = {
    story: async () => null,
    stories: async () => [visible],
    search: async (query) => { searched = query; return [found]; },
    saveExplainer: async () => {}, saveTryGuide: async () => {},
  };
  const result = await ask({ question: 'What happened?', storyIds: [visible.id], history: [] }, {
    store, fetchHtml: async () => '', ai: { json: async () => ({ answer: 'The searched story happened.', storyNumbers: [1] }) },
  });
  assert.equal(searched, 'What happened?');
  assert.deepEqual(result.storyIds, [found.id]);
  assert.deepEqual(result.stories, [{ id: found.id, title: found.title, primaryUrl: found.primaryUrl, sourceName: 'Example' }]);
});
