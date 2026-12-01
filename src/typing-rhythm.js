const PROFILES = Object.freeze({
  balanced: { min: 70, max: 245, center: -0.85, spread: 0.92, persistence: 0.78 },
  deliberate: { min: 125, max: 420, center: -0.55, spread: 0.8, persistence: 0.85 },
  steady: { min: 120, max: 120 },
});

export const DEFAULT_SETTINGS = Object.freeze({
  profile: 'balanced',
  humanLike: true,
  typoRate: 0,
  correctionDelayMs: 450,
  minDelayMs: PROFILES.balanced.min,
  maxDelayMs: PROFILES.balanced.max,
  pauseIntensity: 1,
  extendedSentencePauses: false,
  previewRate: 0,
  seed: '',
});

export function normalizeSettings(settings = {}) {
  settings ??= {};
  const validProfile = typeof settings.profile === 'string' && Object.hasOwn(PROFILES, settings.profile);
  const profile = validProfile ? settings.profile : DEFAULT_SETTINGS.profile;
  const preset = PROFILES[profile];
  const min = numberSetting(settings.minDelayMs, preset.min, 5, 1000, Math.round);
  const max = numberSetting(settings.maxDelayMs, preset.max, 5, 1000, Math.round);
  const savedPreviewRate = settings.previewWordChanges === true ? 0.18 : DEFAULT_SETTINGS.previewRate;
  return {
    profile,
    humanLike: Boolean(settings.humanLike ?? DEFAULT_SETTINGS.humanLike),
    typoRate: numberSetting(settings.typoRate, DEFAULT_SETTINGS.typoRate, 0, 0.4),
    correctionDelayMs: numberSetting(settings.correctionDelayMs, DEFAULT_SETTINGS.correctionDelayMs, 50, 3000, Math.round),
    minDelayMs: Math.min(min, max),
    maxDelayMs: Math.max(min, max),
    pauseIntensity: numberSetting(settings.pauseIntensity, DEFAULT_SETTINGS.pauseIntensity, 0, 3),
    extendedSentencePauses: settings.extendedSentencePauses === true,
    previewRate: numberSetting(settings.previewRate, savedPreviewRate, 0, 1),
    seed: typeof settings.seed === 'string' || Number.isFinite(settings.seed) ? String(settings.seed) : '',
  };
}

function numberSetting(value, fallback, minimum, maximum, convert = Number) {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return fallback;
  const number = convert(value);
  return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, number)) : fallback;
}

export function seededRandom(seed) {
  let state = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    state = Math.imul(state ^ seed.charCodeAt(index), 16777619);
  }
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function createRhythm(settings, random) {
  const { profile, humanLike, minDelayMs, maxDelayMs, pauseIntensity } = settings;
  const span = maxDelayMs - minDelayMs;
  if (profile === 'steady') return () => Math.round(minDelayMs + span / 2);
  if (!humanLike) return () => minDelayMs + Math.floor(random() * (span + 1));

  const { center, spread, persistence } = PROFILES[profile];
  const innovation = Math.sqrt(1 - persistence ** 2);
  let tempo;
  return (boundary) => {
    const noise = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    tempo = tempo === undefined ? noise : persistence * tempo + innovation * noise;
    const fraction = 1 / (1 + Math.exp(-(center + spread * tempo)));
    const extended = settings.extendedSentencePauses && pauseIntensity > 0 && boundary?.sentence && random() < 0.35
      ? 900 + Math.floor(random() * 1201)
      : 0;
    return Math.round(minDelayMs + span * fraction + (boundary?.pauseMs ?? 0) * pauseIntensity) + extended;
  };
}
