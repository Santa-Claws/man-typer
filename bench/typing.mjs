import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createTypingPlan } from '../src/typing-plan.js';

const revision = 'bbfe8ca5ac4fe1fe5d05eff975e333c5be467e6d';
const legacySource = execFileSync('git', ['show', `${revision}:src/typing-plan.js`], {
  cwd: new URL('..', import.meta.url),
  encoding: 'utf8',
});
const { createTypingPlan: legacy } = await import(
  `data:text/javascript;base64,${Buffer.from(legacySource).toString('base64')}`
);

const corpus = [
  'The parcel arrived on Tuesday, just before the rain. Leave it by the blue door!',
  'First item:\t12 bolts; second item:\t4 brackets.\n\nEnd of list.\r\n',
  'Cafe\u0301, Straße, 中文、日本語。 नमस्ते! مرحبًا؟ 👩🏽‍💻 🇨🇦\n',
  'const sample = [1, 2, 3];\n\treturn sample.length;  // count\n',
];
const repeated = 'a'.repeat(1000);

function randomFor(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function replay(actions) {
  let output = '';
  for (const action of actions) {
    if (action.type === 'insert') output += action.text;
    if (action.type === 'backspace') output = [...output].slice(0, -action.count).join('');
  }
  return output;
}

function measure(plan, settings) {
  let duration = 0;
  let exact = 0;
  let reproducible = 0;
  const intervals = [];
  for (let seed = 1; seed <= 32; seed += 1) {
    for (const text of corpus) {
      const actions = plan(text, settings, randomFor(seed));
      exact += Number(replay(actions) === text);
      reproducible += Number(JSON.stringify(actions) === JSON.stringify(plan(text, settings, randomFor(seed))));
      let previousInsert;
      let elapsed = 0;
      for (const action of actions) {
        if (action.type === 'pause') elapsed += action.durationMs;
        if (action.type !== 'insert') continue;
        if (previousInsert !== undefined) intervals.push(elapsed - previousInsert);
        previousInsert = elapsed;
      }
      duration += elapsed;
    }
  }
  intervals.sort((a, b) => a - b);
  const delays = homogeneousDelays(plan, settings);
  return {
    exact,
    reproducible,
    'batch seconds': +(duration / 32 / 1000).toFixed(2),
    'mean ms': +(intervals.reduce((sum, value) => sum + value, 0) / intervals.length).toFixed(1),
    'p50 ms': intervals[Math.floor(intervals.length * 0.5)],
    'p95 ms': intervals[Math.floor(intervals.length * 0.95)],
    'p99 ms': intervals[Math.floor(intervals.length * 0.99)],
    'lag-1': lagOne(delays),
  };
}

function lagOne(values) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const centered = values.map(value => value - mean);
  const variance = centered.reduce((sum, value) => sum + value ** 2, 0);
  if (variance === 0) return null;
  const pairs = centered.slice(1).reduce((sum, value, index) => sum + value * centered[index], 0);
  return +(pairs / variance).toFixed(3);
}

function homogeneousDelays(plan, settings) {
  return plan(repeated, { ...settings, typoRate: 0 }, randomFor(12))
    .filter(({ type }) => type === 'pause').map(({ durationMs }) => durationMs);
}

function shuffle(values, random) {
  const result = values.slice();
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

function windowVariation(values) {
  const means = [];
  for (let offset = 0; offset + 20 <= values.length; offset += 20) {
    means.push(values.slice(offset, offset + 20).reduce((sum, value) => sum + value, 0) / 20);
  }
  const mean = means.reduce((sum, value) => sum + value, 0) / means.length;
  return +Math.sqrt(means.reduce((sum, value) => sum + (value - mean) ** 2, 0) / means.length).toFixed(2);
}

const results = { 'legacy defaults': measure(legacy, {}) };
const compare = !process.argv.includes('--baseline');
if (compare) {
  results['balanced defaults'] = measure(createTypingPlan, {});
  results['balanced, legacy settings'] = measure(createTypingPlan, {
    minDelayMs: 35, maxDelayMs: 80, typoRate: 0.06,
  });
  results.deliberate = measure(createTypingPlan, { profile: 'deliberate' });
  results.steady = measure(createTypingPlan, { profile: 'steady' });
}
console.table(results);
for (const row of Object.values(results)) {
  assert.equal(row.exact, 128);
  assert.equal(row.reproducible, 128);
}
if (compare) {
  const correlated = homogeneousDelays(createTypingPlan, {});
  const shuffled = shuffle(correlated, randomFor(113));
  const variation = (values) => ({ 'lag-1': lagOne(values), '20-step mean SD, ms': windowVariation(values) });
  console.table({ correlated: variation(correlated), shuffled: variation(shuffled) });
}
