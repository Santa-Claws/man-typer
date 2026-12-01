import assert from 'node:assert/strict';
import test from 'node:test';
import { createTypingPlan, iterateTypingPlan, normalizeSettings } from '../src/typing-plan.js';
import { WORD_PREVIEWS, wordPreview } from '../src/word-previews.js';

function replay(actions) {
  let result = '';
  for (const action of actions) {
    if (action.type === 'insert') result += action.text;
    if (action.type === 'backspace') result = [...result].slice(0, -action.count).join('');
  }
  return result;
}

test('disabled human mode types an exact literal sequence', () => {
  const text = 'Hello, café!\nA 😀';
  const actions = createTypingPlan(text, { humanLike: false, minDelayMs: 10, maxDelayMs: 10 }, () => 0);
  assert.equal(replay(actions), text);
  assert.equal(actions.some((action) => action.type === 'backspace'), false);
});

test('corrections leave the final clipboard text unchanged', () => {
  const text = 'Typing words should remain exact.';
  const actions = createTypingPlan(text, { typoRate: 0.4 }, () => 0.2);
  assert.equal(replay(actions), text);
  assert.ok(actions.some((action) => action.type === 'backspace'));
});

test('the planner preserves whitespace and punctuation', () => {
  const text = 'one\t two\n\nthree...';
  assert.equal(replay(createTypingPlan(text, { humanLike: false }, () => 0.5)), text);
});

test('settings are clamped to safe ranges', () => {
  assert.deepEqual(normalizeSettings({ typoRate: 5, minDelayMs: -1, correctionDelayMs: 99999 }), {
    profile: 'balanced',
    humanLike: true,
    typoRate: 0.4,
    correctionDelayMs: 3000,
    minDelayMs: 5,
    maxDelayMs: 245,
    pauseIntensity: 1,
    extendedSentencePauses: false,
    previewRate: 0,
    seed: '',
  });
});


test('preserves complete graphemes and the original UTF-16 sequence', () => {
  const units = ['e\u0301', '👩🏽‍💻', '🇨🇦', '1️⃣', '\r\n', 'अ', '\t', '\uD800', ' '];
  const plan = createTypingPlan(units.join(''), { typoRate: 0.4 }, () => 0);
  assert.deepEqual(plan.filter(action => action.type === 'insert').map(action => action.text), units);
  assert.equal(replay(plan), units.join(''));
  assert.deepEqual(createTypingPlan(''), []);
});

test('seed controls timing and corrections, including through the lazy API', () => {
  const text = 'Alphabetical words with unmistakable rhythm. '.repeat(10);
  const settings = { seed: 'selected 🎲', typoRate: 0.4 };
  const plan = createTypingPlan(text, settings);
  assert.deepEqual([...iterateTypingPlan(text, settings)], plan);
  assert.notDeepEqual(createTypingPlan(text, { ...settings, seed: 'different' }), plan);
  assert.ok(plan.some(action => action.type === 'backspace'));
  assert.equal(replay(plan), text);
  for (const type of [0, 0.1, 0.2, 0.35, 0.7, 0.99]) {
    const original = 'Cafe\u0301 XYZ testing ñandú 👩‍💻. one two three!';
    assert.equal(replay(createTypingPlan(original, settings, () => type)), original);
  }
});

test('steady produces fixed spacing without corrections or structural pauses', () => {
  const text = 'One! Two\r\n\r\nThree.';
  const plan = createTypingPlan(text, { profile: 'steady', typoRate: 0.4, minDelayMs: 50, maxDelayMs: 60 }, () => {
    assert.fail('steady must not sample randomness');
  });
  assert.equal(replay(plan), text);
  assert.deepEqual(plan.filter(action => action.type === 'pause').map(action => action.durationMs), Array(15).fill(55));
  assert.equal(plan.at(-1).type, 'insert');
});

test('boundary costs occur once before the next visible text', () => {
  const plan = createTypingPlan('3.14,  a?!” b\r\n\r\nc。次', { minDelayMs: 10, maxDelayMs: 10, seed: 0 });
  const enriched = plan.flatMap((action, index) =>
    action.type === 'pause' && action.durationMs > 10 ? [[plan[index + 1].text, action.durationMs]] : [],
  );
  assert.deepEqual(enriched, [['a', 75], ['b', 170], ['c', 310], ['次', 170]]);
  const flat = createTypingPlan('a. b', { humanLike: false, minDelayMs: 10, maxDelayMs: 10 });
  assert.deepEqual(flat.filter(action => action.type === 'pause').map(action => action.durationMs), [10, 10, 10]);
});

test('preserves saved speed and typo values and normalizes invalid values', () => {
  const settings = normalizeSettings({
    profile: 'unknown', minDelayMs: 80, maxDelayMs: 35, typoRate: 0.06,
    correctionDelayMs: '', pauseIntensity: NaN, seed: 0,
  });
  assert.deepEqual(settings, {
    profile: 'balanced', humanLike: true, minDelayMs: 35, maxDelayMs: 80,
    typoRate: 0.06, correctionDelayMs: 450, pauseIntensity: 1,
    extendedSentencePauses: false, previewRate: 0, seed: '0',
  });
});

test('extended rests apply to sentence boundaries once, including before a new paragraph', () => {
  const text = '3.14, a?!” b\r\n\r\nc。次.\nDone.';
  const settings = { minDelayMs: 10, maxDelayMs: 10, extendedSentencePauses: true };
  const plan = createTypingPlan(text, settings, () => 0);
  const rests = plan.flatMap((action, index) =>
    action.durationMs >= 900 ? [[plan[index + 1].text, action.durationMs]] : [],
  );
  assert.deepEqual(rests, [['b', 1070], ['次', 1070], ['D', 1085]]);
  assert.equal(replay(plan), text);
  assert.equal(createTypingPlan(text, { ...settings, pauseIntensity: 0 }, () => 0)
    .some(action => action.durationMs > 10), false);
});

test('a preview types the substitute, waits, and erases it before restoring the source', () => {
  const text = 'A quick test. A Quiet room. A QUICK check. café 👩🏽‍💻';
  const settings = { previewRate: 0.18, minDelayMs: 5, maxDelayMs: 5 };
  const plan = createTypingPlan(text, settings, () => 0);
  const previews = plan.flatMap((action, index) => {
    if (action.type !== 'backspace') return [];
    assert.equal(plan[index - 1].durationMs, 450);
    assert.deepEqual(plan[index + 1], { type: 'pause', durationMs: 150 });
    return [replay(plan.slice(0, index)).slice(-action.count)];
  });
  assert.deepEqual(previews, ['rapid', 'Calm']);
  assert.equal(replay(plan), text);
});

test('opt-in effects are reproducible and steady ignores them', () => {
  const text = 'A quick test. A Quiet room! A simple check. Καλημέρα. 🇨🇦';
  const settings = { extendedSentencePauses: true, previewRate: 0.18, typoRate: 0.4 };
  for (let seed = 0; seed < 32; seed += 1) {
    const seeded = { ...settings, seed };
    const plan = createTypingPlan(text, seeded);
    assert.deepEqual(createTypingPlan(text, seeded), plan);
    assert.equal(replay(plan), text);
  }
  assert.deepEqual(
    createTypingPlan(text, { ...settings, profile: 'steady' }, () => 0),
    createTypingPlan(text, { profile: 'steady' }),
  );
});


test('every bundled substitute restores both lowercase and initial-capital source words', () => {
  const settings = { previewRate: 1, minDelayMs: 5, maxDelayMs: 5 };
  const entries = Object.entries(WORD_PREVIEWS);
  assert.ok(entries.length >= 2000);
  const capitalize = (word) => word[0].toUpperCase() + word.slice(1);
  for (const [source, substitute] of entries) {
    assert.match(source, /^[a-z]+$/);
    assert.match(substitute, /^[a-z]+$/);
    assert.notEqual(source, substitute);
    for (const [word, expected] of [[source, substitute], [capitalize(source), capitalize(substitute)]]) {
      const text = `© ${word}. 👩🏽‍💻`;
      const actions = createTypingPlan(text, settings, () => 0);
      const erase = actions.findIndex(action => action.type === 'backspace');
      assert.ok(erase > 0, `missing preview for ${word}`);
      assert.equal(replay(actions.slice(0, erase)), `© ${expected}`);
      assert.equal(actions[erase].count, expected.length);
      assert.equal(replay(actions), text);
    }
  }
  assert.equal(wordPreview('QUICK'), null);
  assert.equal(wordPreview('constructor'), null);
});


test('preview rate clamps to the slider range and preserves saved preview settings', () => {
  assert.equal(normalizeSettings({}).previewRate, 0);
  assert.equal(normalizeSettings({ previewWordChanges: true }).previewRate, 0.18);
  assert.equal(normalizeSettings({ previewWordChanges: false }).previewRate, 0);
  assert.equal(normalizeSettings({ previewWordChanges: true, previewRate: '0' }).previewRate, 0);
  assert.equal(normalizeSettings({ previewRate: -1 }).previewRate, 0);
  assert.equal(normalizeSettings({ previewRate: 2 }).previewRate, 1);
});

test('preview rate targets all words, with choices sampled across seeds', () => {
  const text = 'We should begin the quick review and finish with a simple reply for the entire group.';
  const outputs = new Set();
  for (let seed = 0; seed < 32; seed += 1) {
    const actions = createTypingPlan(text, { previewRate: 0.33, seed });
    assert.equal(actions.filter(action => action.type === 'backspace').length, 5);
    assert.equal(replay(actions), text);
    outputs.add(JSON.stringify(actions.filter(action => action.type !== 'pause')));
  }
  assert.ok(outputs.size > 1);
});

test('preview rate rounds to whole words and is capped by dictionary matches', () => {
  const text = 'The quick qzx qzx qzx qzx qzx qzx qzx';
  const count = (previewRate) => createTypingPlan(text, { previewRate, seed: 0 })
    .filter(action => action.type === 'backspace').length;
  assert.equal(count(0), 0);
  assert.equal(count(0.01), 0);
  assert.equal(count(0.33), 1);
  assert.equal(count(1), 1);
});


test('common occupations, past-tense verbs, and plurals can all trigger previews', () => {
  const text = 'The actor began writing during her career. She raised children and later retired. Her private records survived.';
  const actions = createTypingPlan(text, { previewRate: 1, seed: 'biography' });
  const substitutes = actions.flatMap((action, index) => action.type === 'backspace'
    ? [replay(actions.slice(0, index)).slice(-action.count)] : []);
  assert.deepEqual(substitutes, [
    'performer', 'started', 'composing', 'profession', 'reared', 'offspring',
    'afterward', 'withdrew', 'personal', 'accounts', 'endured',
  ]);
  assert.equal(replay(actions), text);
});
