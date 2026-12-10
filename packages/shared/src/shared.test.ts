import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readableBrief, StorySummary, wordCount, storyScore } from './index';

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
const base = { index: 0, title: 'Hono 5 ships with a new router', tags: ['hono'], category: 'dev' as const };

test('a published brief must contain 60 to 100 words', () => {
  assert.equal(wordCount('  a  b\nc '), 3);
  assert.equal(StorySummary.safeParse({ ...base, summary: words(59) }).success, false);
  assert.equal(StorySummary.safeParse({ ...base, summary: words(60) }).success, true);
  assert.equal(StorySummary.safeParse({ ...base, summary: words(100) }).success, true);
  assert.equal(StorySummary.safeParse({ ...base, summary: words(101) }).success, false);
  assert.equal(StorySummary.safeParse({ ...base, summary: `${words(60)}. Read the original article for full details.` }).success, false);
});

test('older summaries fit the range only when they can end on a complete sentence', () => {
  const first = 'The company updated its developer tools and documented how existing customers can migrate their workflows.';
  const firstFour = [first, 'The release is available to teams who use the hosted service and to those who run the software themselves.', 'The updated tools improve diagnostics and add a report that developers can consult when an automated job fails.', 'The company published migration instructions alongside the update and will maintain the previous release during the transition.'].join(' ');
  const ending = 'Several developers said they planned to test these changes with a range of projects, production systems, deployment configurations, database versions, permissions, and integrations before they began moving customer applications to the new release later in the year.';
  assert.ok(wordCount(`${firstFour} ${ending}`) > 100);
  assert.equal(readableBrief(`${firstFour} ${ending}`), firstFour);
  const singleSentence = `${words(110)}.`;
  assert.equal(readableBrief(singleSentence), singleSentence);
  assert.equal(readableBrief(`${first} Read the original article for full details.`), first);
});

test('more sources rank higher, older stories rank lower', () => {
  const now = new Date('2026-10-19T12:00:00Z');
  const oneHourAgo = new Date('2026-10-19T11:00:00Z');
  const dayAgo = new Date('2026-10-18T12:00:00Z');
  assert.ok(storyScore(5, oneHourAgo, now) > storyScore(1, oneHourAgo, now));
  assert.ok(storyScore(1, oneHourAgo, now) > storyScore(1, dayAgo, now));
});
