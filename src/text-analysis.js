const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
const wordUnit = /^[\p{L}\p{N}]/u;
const apostrophe = /^['’]$/u;
const sentencePauseMs = 160;
const closing = /^[\p{Pe}\p{Pf}"']/u;

export function* segmentText(text) {
  for (const { segment } of graphemes.segment(text)) yield segment;
}

export function* analyzeText(text) {
  let word = [];
  let joiner;
  for (const segment of segmentText(text)) {
    if (wordUnit.test(segment)) {
      if (joiner) word.push(joiner);
      word.push(segment);
      joiner = undefined;
      continue;
    }
    if (word.length && !joiner && apostrophe.test(segment)) {
      joiner = segment;
      continue;
    }
    if (word.length) yield { units: word, word: true };
    word = [];
    if (joiner) yield { units: [joiner], word: false };
    joiner = undefined;
    yield { units: [segment], word: false };
  }
  if (word.length) yield { units: word, word: true };
  if (joiner) yield { units: [joiner], word: false };
}

export function createBoundaryTracker() {
  let punctuation = 0;
  let pending = 0;
  let lineBreaks = 0;
  let unspacedSentence = false;

  // Carry punctuation across closing quotes and whitespace, then apply
  // the strongest boundary once, before the next visible unit.
  return (unit) => {
    if (/^\s+$/u.test(unit)) {
      if (/[\r\n\u2028\u2029]/u.test(unit)) lineBreaks += 1;
      pending = Math.max(pending, punctuation, lineBreaks > 1 ? 300 : lineBreaks ? 175 : 20);
      return null;
    }
    if (!lineBreaks && /^[。！？؟]/u.test(unit)) {
      punctuation = sentencePauseMs;
      pending = Math.max(pending, punctuation);
      unspacedSentence = true;
      return null;
    }
    if (unspacedSentence && closing.test(unit) && !lineBreaks) return null;
    const boundary = pending ? { pauseMs: pending, sentence: punctuation === sentencePauseMs } : null;
    if (pending) punctuation = 0;
    pending = 0;
    lineBreaks = 0;
    unspacedSentence = false;
    if (/^[.!?…]/u.test(unit)) {
      punctuation = sentencePauseMs;
    } else if (/^[,;:、，；：]/u.test(unit)) {
      punctuation = Math.max(punctuation, 65);
    } else if (!closing.test(unit)) {
      punctuation = 0;
    }
    return boundary;
  };
}
