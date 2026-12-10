import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSummaryResponse, summarizeGroups } from './activities/summarize';

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const good = (index: number) => ({ index, title: 'Hono 5 ships a faster router', summary: words(80), tags: ['hono'], category: 'dev' });

test('sorts AI output into good, insufficient and invalid per story', () => {
  const raw = [
    good(0),
    { index: 1, insufficient: true },
    { ...good(2), summary: words(101) },
    // story 3 missing entirely
  ];
  const r = parseSummaryResponse(raw, 4);
  assert.deepEqual(r.summaries.map((s) => s.groupIndex), [0]);
  assert.deepEqual(r.insufficient, [1]);
  assert.deepEqual(r.invalid, [2, 3]);
});

test('garbage response marks every story invalid instead of crashing', () => {
  assert.deepEqual(parseSummaryResponse({ oops: true }, 2).invalid, [0, 1]);
});

test('provider outage can retry without publishing an incomplete source preview', async () => {
  const input = { articles: [], text: 'The tool helps teams review changes.' };
  await assert.rejects(summarizeGroups([input], async () => { throw Object.assign(new Error('unavailable'), { status: 503 }); }), { message: 'unavailable', status: 503 });
});

test('other provider errors still retry through Temporal', async () => {
  await assert.rejects(summarizeGroups([], async () => { throw Object.assign(new Error('rate limited'), { status: 429 }); }), /rate limited/);
});
