import { normalizeSettings } from './src/typing-plan.js';

const form = document.querySelector('#settings-form');
const profile = document.querySelector('#profile');
const extendedSentencePauses = document.querySelector('#extendedSentencePauses');
const previewRate = document.querySelector('#previewRate');
const previewRateValue = document.querySelector('#previewRateValue');
const humanLike = document.querySelector('#humanLike');
const typoRate = document.querySelector('#typoRate');
const typoRateValue = document.querySelector('#typoRateValue');
const status = document.querySelector('#status');
const startTypingButton = document.querySelector('#startTyping');
const stopTypingButton = document.querySelector('#stopTyping');
const typingStatus = document.querySelector('#typingStatus');

const { settings = {} } = await chrome.storage.local.get('settings');
populate(normalizeSettings(settings));
const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
updateTypingControls(false);
if (activeTab?.id) {
  const { running, error } = await chrome.runtime.sendMessage({ type: 'get-typing-state', tabId: activeTab.id });
  updateTypingControls(running, error);
}

profile.addEventListener('change', () => {
  const preset = normalizeSettings({ profile: profile.value });
  document.querySelector('#minDelayMs').value = preset.minDelayMs;
  document.querySelector('#maxDelayMs').value = preset.maxDelayMs;
  updateTimingControls();
});
humanLike.addEventListener('change', updateTimingControls);
typoRate.addEventListener('input', () => updateRateLabel(typoRate, typoRateValue));
previewRate.addEventListener('input', () => updateRateLabel(previewRate, previewRateValue));
startTypingButton.addEventListener('click', () => controlTyping('start-typing'));
stopTypingButton.addEventListener('click', () => controlTyping('stop-typing'));
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'typing-state' && message.tabId === activeTab?.id) {
    updateTypingControls(message.running, message.error);
  }
});
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const next = normalizeSettings({
    profile: profile.value,
    seed: document.querySelector('#seed').value,
    humanLike: humanLike.checked,
    extendedSentencePauses: extendedSentencePauses.checked,
    previewRate: previewRate.value,
    typoRate: typoRate.value,
    minDelayMs: document.querySelector('#minDelayMs').value,
    maxDelayMs: document.querySelector('#maxDelayMs').value,
    correctionDelayMs: document.querySelector('#correctionDelayMs').value,
    pauseIntensity: document.querySelector('#pauseIntensity').value,
  });
  await chrome.storage.local.set({ settings: next });
  populate(next);
  status.textContent = 'Saved.';
  setTimeout(() => { status.textContent = ''; }, 1500);
});

function populate(settings) {
  profile.value = settings.profile;
  document.querySelector('#seed').value = settings.seed;
  humanLike.checked = settings.humanLike;
  extendedSentencePauses.checked = settings.extendedSentencePauses;
  previewRate.value = settings.previewRate;
  typoRate.value = settings.typoRate;
  document.querySelector('#minDelayMs').value = settings.minDelayMs;
  document.querySelector('#maxDelayMs').value = settings.maxDelayMs;
  document.querySelector('#correctionDelayMs').value = settings.correctionDelayMs;
  document.querySelector('#pauseIntensity').value = settings.pauseIntensity;
  updateRateLabel(typoRate, typoRateValue);
  updateRateLabel(previewRate, previewRateValue);
  updateTimingControls();
}

function updateTimingControls() {
  humanLike.disabled = profile.value === 'steady';
  const expressive = humanLike.checked && !humanLike.disabled;
  typoRate.disabled = !expressive;
  extendedSentencePauses.disabled = !expressive;
  previewRate.disabled = !expressive;
  document.querySelector('#correctionDelayMs').disabled = !expressive;
  document.querySelector('#pauseIntensity').disabled = !expressive;
}

function updateRateLabel(input, output) {
  const percentage = `${Math.round(Number(input.value) * 100)}%`;
  output.value = percentage;
  input.setAttribute('aria-valuetext', percentage);
}

async function controlTyping(type) {
  if (!activeTab?.id) {
    typingStatus.textContent = 'No active tab is available.';
    return;
  }
  try {
    const message = { type, tabId: activeTab.id };
    if (type === 'start-typing') {
      message.text = await navigator.clipboard.readText();
      if (!message.text) {
        typingStatus.textContent = 'Copy some text first.';
        return;
      }
    }
    const { running, error } = await chrome.runtime.sendMessage(message);
    updateTypingControls(running, error);
    if (type === 'start-typing' && running) window.close();
  } catch (error) {
    console.warn('man-typer could not read the clipboard', error);
    typingStatus.textContent = 'Could not read the clipboard. Copy the text, then try again.';
  }
}

function updateTypingControls(running, error) {
  startTypingButton.disabled = running;
  stopTypingButton.disabled = !running;
  typingStatus.textContent = running
    ? 'Typing clipboard text in the focused field.'
    : error || 'Focus a field, then start typing.';
}
