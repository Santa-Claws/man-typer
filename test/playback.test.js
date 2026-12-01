import assert from 'node:assert/strict';
import test from 'node:test';
import { playTypingPlan } from '../src/playback.js';

test('abort wakes a long pause and suppresses subsequent edits', { timeout: 1000 }, async () => {
  const controller = new AbortController();
  const insertions = [];
  const plan = [
    { type: 'insert', text: 'first' },
    { type: 'pause', durationMs: 60_000 },
    { type: 'insert', text: 'second' },
  ];
  const playback = playTypingPlan(plan, { insert: (text) => insertions.push(text) }, controller.signal);
  // The first insertion resolves on the next microtask, entering the pause.
  await Promise.resolve();
  controller.abort();
  await playback;
  assert.deepEqual(insertions, ['first']);
});

test('edits finish in order and a failed command stops playback', async () => {
  const failure = new Error('destination disconnected');
  const edits = [];
  const { signal } = new AbortController();
  const plan = [
    { type: 'insert', text: 'wrong' },
    { type: 'backspace', count: 5 },
    { type: 'insert', text: 'right' },
    { type: 'insert', text: 'extra' },
  ];
  await assert.rejects(playTypingPlan(plan, {
    async insert(text) {
      if (text === 'right') throw failure;
      edits.push(text);
    },
    async backspace(count, cancellation) {
      assert.equal(cancellation, signal);
      edits.push(count);
    },
  }, signal), failure);
  assert.deepEqual(edits, ['wrong', 5]);
});
