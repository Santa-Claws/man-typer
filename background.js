import { iterateTypingPlan } from './src/typing-plan.js';
import { playTypingPlan, wait } from './src/playback.js';

const tasks = new Map();
const errors = new Map();
const noTarget = 'Focus an editable field, then try again.';
const inaccessible = 'Chrome could not access this page. Try an editable field on a regular webpage.';
const failed = 'Typing ended early. Check the destination text before starting again.';

chrome.tabs.onRemoved.addListener((tabId) => {
  stopTyping(tabId);
  errors.delete(tabId);
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading' && tasks.has(tabId)) stopTyping(tabId);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const tabId = message?.tabId;
  if (!Number.isInteger(tabId) || tabId < 0) return;
  if (message.type === 'get-typing-state') {
    sendResponse(typingState(tabId));
  } else if (message.type === 'start-typing' && typeof message.text === 'string') {
    startTyping(tabId, message.text);
    sendResponse(typingState(tabId));
  } else if (message.type === 'stop-typing') {
    stopTyping(tabId);
    sendResponse(typingState(tabId));
  }
});

function startTyping(tabId, text) {
  if (!text) return;
  const previous = tasks.get(tabId);
  previous?.controller.abort();
  errors.delete(tabId);
  const task = { controller: new AbortController() };
  tasks.set(tabId, task);
  task.done = runTyping(tabId, task, previous, text);
  publishState(tabId);
}

async function runTyping(tabId, task, previous, text) {
  const { signal } = task.controller;
  const target = { tabId };
  let attached = false;
  try {
    // Only the previous run may detach its session. Wait for that cleanup
    // even if Stop was already pressed or attach was still pending.
    await previous?.done;
    if (signal.aborted) return;
    const { settings = {} } = await chrome.storage.local.get('settings');
    await wait(100, signal);
    if (signal.aborted) return;
    const focusError = await restoreTypingFocus(tabId);
    if (signal.aborted) return;
    if (focusError) {
      errors.set(tabId, focusError);
      return;
    }
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    if (signal.aborted) return;
    await playTypingPlan(iterateTypingPlan(text, settings), {
      insert: (value) => chrome.debugger.sendCommand(target, 'Input.insertText', { text: value }),
      backspace: (count) => pressBackspace(target, count, signal),
    }, signal);
  } catch (error) {
    if (!signal.aborted) {
      errors.set(tabId, failed);
      console.warn('man-typer could not complete typing', error);
    }
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => {});
    if (tasks.get(tabId) === task) {
      tasks.delete(tabId);
      publishState(tabId);
    }
  }
}

async function restoreTypingFocus(tabId) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const selector = 'input:is(:not([type]), [type="text"], [type="search"], [type="email"], [type="tel"], [type="url"], [type="number"], [type="password"]), textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';
      // Embedded and canvas editors can already have focus without exposing
      // a top-level editable element. Let Chrome route input to that focus.
      const active = document.activeElement;
      if (active?.matches('iframe, canvas, [role="textbox"]:not([aria-readonly="true"])')) return true;
      const target = active?.closest(selector) || document.querySelector('[data-man-typer-target]');
      if (!(target instanceof HTMLElement) || !target.matches(selector) || target.matches(':disabled, [readonly]')) {
        return false;
      }
      target.focus({ preventScroll: true });
      target.removeAttribute('data-man-typer-target');
      return document.activeElement === target || target.contains(document.activeElement);
    },
  }).catch(() => []);
  if (!frame) return inaccessible;
  return frame.result === true ? undefined : noTarget;
}

function stopTyping(tabId) {
  const task = tasks.get(tabId);
  if (!task) return;
  task.controller.abort();
  errors.delete(tabId);
  publishState(tabId);
}

function typingState(tabId) {
  const task = tasks.get(tabId);
  return { running: Boolean(task && !task.controller.signal.aborted), error: errors.get(tabId) };
}

function publishState(tabId) {
  chrome.runtime.sendMessage({ type: 'typing-state', tabId, ...typingState(tabId) }).catch(() => {});
}

async function pressBackspace(target, count, signal) {
  const key = { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 };
  for (let index = 0; index < count && !signal.aborted; index += 1) {
    await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyDown', ...key });
    await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  }
}
