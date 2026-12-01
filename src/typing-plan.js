import { analyzeText, createBoundaryTracker, segmentText } from './text-analysis.js';
import { createRhythm, normalizeSettings, seededRandom } from './typing-rhythm.js';

export { DEFAULT_SETTINGS, normalizeSettings } from './typing-rhythm.js';

const KEY_NEIGHBORS = {
  a: 'qwsz', b: 'vghn', c: 'xdfv', d: 'ersfcx', e: 'wrsd', f: 'rtdgvc',
  g: 'tyfhvb', h: 'yugjbn', i: 'uojk', j: 'uikhmn', k: 'iojlm', l: 'opk',
  m: 'njk', n: 'bhjm', o: 'ipkl', p: 'ol', q: 'wa', r: 'etdf', s: 'awedxz',
  t: 'ryfg', u: 'yihj', v: 'cfgb', w: 'qase', x: 'zsdc', y: 'tugh', z: 'asx',
};

// Local English examples for previewing a temporary substitution.
const WORD_PREVIEWS = new Map(Object.entries({
  begin: 'start', calm: 'quiet', clear: 'plain', close: 'shut',
  finish: 'complete', help: 'assist', large: 'big', quick: 'rapid',
  quiet: 'calm', small: 'little', start: 'begin', simple: 'straightforward',
}));

export function createTypingPlan(text, rawSettings = {}, random) {
  return [...iterateTypingPlan(text, rawSettings, random)];
}

export function* iterateTypingPlan(text, rawSettings = {}, random) {
  if (typeof text !== 'string') throw new TypeError('Typing text must be a string');
  const settings = normalizeSettings(rawSettings);
  random ??= settings.seed === '' ? Math.random : seededRandom(settings.seed);
  const rhythm = createRhythm(settings, random);
  const boundaryBefore = createBoundaryTracker();
  let first = true;
  for (const action of planEdits(text, settings, random)) {
    if (action.type === 'insert') {
      const boundary = boundaryBefore(action.text);
      if (!first) yield { type: 'pause', durationMs: rhythm(boundary) };
      first = false;
    }
    yield action;
  }
}

function* planEdits(text, settings, random) {
  const expressive = settings.humanLike && settings.profile !== 'steady';
  const allowCorrections = expressive && settings.typoRate > 0;
  const allowPreviews = expressive && settings.previewWordChanges;
  if (!allowCorrections && !allowPreviews) {
    yield* inserts(segmentText(text));
    return;
  }
  let previousUnit;
  for (const { units, word } of analyzeText(text)) {
    const original = word ? units.join('') : '';
    const preview = allowPreviews && previousUnit === ' ' ? wordPreview(original) : null;
    previousUnit = units.at(-1);
    if (preview && random() < 0.18) {
      yield* inserts(preview);
      yield { type: 'pause', durationMs: randomInt(450, 1100, random) };
      yield { type: 'backspace', count: preview.length };
      yield* inserts(units);
      continue;
    }
    const mistake = allowCorrections && /^[A-Za-z]{3,}$/.test(original) && random() < settings.typoRate
      ? makeMistake(original, random)
      : null;
    let prefix = 0;
    if (mistake && mistake !== original) {
      while (prefix < mistake.length && mistake[prefix] === original[prefix]) prefix += 1;
      if (prefix < mistake.length) {
        yield* inserts(mistake);
        yield { type: 'pause', durationMs: settings.correctionDelayMs };
        yield { type: 'backspace', count: mistake.length - prefix };
      } else {
        // A missing final letter only requires the normal insertion path.
        prefix = 0;
      }
    }
    yield* inserts(units.slice(prefix));
  }
}

function wordPreview(original) {
  const replacement = WORD_PREVIEWS.get(original.toLowerCase());
  if (!replacement) return null;
  if (/^[a-z]+$/.test(original)) return replacement;
  if (/^[A-Z][a-z]+$/.test(original)) return replacement[0].toUpperCase() + replacement.slice(1);
  return null;
}

function* inserts(units) {
  for (const text of units) yield { type: 'insert', text };
}

function makeMistake(word, random) {
  const characters = [...word];
  const index = randomInt(1, characters.length - 1, random);
  const original = characters[index];
  const lower = original.toLowerCase();
  const neighborKeys = KEY_NEIGHBORS[lower];
  const possibleKinds = ['omit', 'duplicate'];
  if (index < characters.length - 1) possibleKinds.push('transpose');
  if (neighborKeys) possibleKinds.push('substitute');
  const kind = possibleKinds[randomInt(0, possibleKinds.length - 1, random)];
  if (kind === 'omit') return characters.filter((_, i) => i !== index).join('');
  if (kind === 'duplicate') return [...characters.slice(0, index + 1), original, ...characters.slice(index + 1)].join('');
  if (kind === 'transpose') {
    [characters[index], characters[index + 1]] = [characters[index + 1], characters[index]];
    return characters.join('');
  }
  const replacement = neighborKeys[randomInt(0, neighborKeys.length - 1, random)];
  characters[index] = original === lower ? replacement : replacement.toUpperCase();
  return characters.join('');
}

function randomInt(min, max, random) {
  return Math.floor(random() * (max - min + 1)) + min;
}
