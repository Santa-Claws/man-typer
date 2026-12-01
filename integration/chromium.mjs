import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createTypingPlan } from '../src/typing-plan.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'man-typer-test-'));
const profile = join(scratch, 'profile');
const extension = join(scratch, 'extension');
await mkdir(extension);
const files = ['manifest.json', 'background.js', 'focus-tracker.js', 'icon.png', 'popup.html', 'popup.js', 'popup.css', 'src'];
await Promise.all(files.map(name => cp(join(root, name), join(extension, name), { recursive: true })));
const manifestPath = join(extension, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
// A headless popup page cannot grant activeTab through the toolbar button.
manifest.host_permissions = ['http://127.0.0.1/*'];
await writeFile(manifestPath, JSON.stringify(manifest));
const server = createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (request.url === '/embedded') {
    response.end('<!doctype html><iframe srcdoc="<textarea autofocus></textarea>"></iframe>');
    return;
  }
  response.end('<!doctype html><textarea autofocus>prefix: </textarea><script>document.querySelector("textarea").setSelectionRange(8, 8)</script>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const fixture = `http://127.0.0.1:${server.address().port}/`;
const browser = spawn(process.env.CHROMIUM_BIN || 'chromium', [
  '--headless=new', '--no-first-run', '--disable-background-networking',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, `--load-extension=${extension}`, fixture,
], { stdio: 'ignore' });
const sockets = [];
let launchError;
browser.on('error', (error) => { launchError = error; });

async function until(check, description, timeout = 5000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (launchError) throw launchError;
    if (browser.exitCode !== null) throw new Error(`Chromium exited with status ${browser.exitCode}`);
    const result = await check();
    if (result) return result;
    await sleep(20);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function connect(url) {
  const socket = new WebSocket(url);
  sockets.push(socket);
  await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const reply = JSON.parse(event.data);
    const entry = pending.get(reply.id);
    if (!entry) return;
    pending.delete(reply.id);
    if (reply.error) entry.reject(new Error(reply.error.message));
    else entry.resolve(reply.result);
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id;
    const timeout = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error(`No CDP response for ${method}`));
    }, 5000);
    pending.set(requestId, {
      resolve: (value) => { clearTimeout(timeout); resolve(value); },
      reject: (error) => { clearTimeout(timeout); reject(error); },
    });
    socket.send(JSON.stringify({ id: requestId, method, params }));
  });
}

async function evaluate(command, expression) {
  const response = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception.description);
  return response.result.value;
}

try {
  const port = await until(async () => {
    const contents = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    return Number(contents.split('\n')[0]);
  }, 'Chromium debug endpoint');
  const endpoint = `http://127.0.0.1:${port}`;
  const targets = async () => (await fetch(`${endpoint}/json/list`)).json();
  const worker = await until(async () => (await targets()).find(target =>
    target.type === 'service_worker' && target.url.endsWith('/background.js')), 'extension worker');
  const page = await until(async () => (await targets()).find(target => target.url === fixture), 'fixture page');
  const tab = await connect(page.webSocketDebuggerUrl);
  const { webSocketDebuggerUrl } = await (await fetch(`${endpoint}/json/version`)).json();
  const control = await connect(webSocketDebuggerUrl);
  const { targetId } = await control('Target.createTarget', {
    url: new URL('popup.html', worker.url).href,
    background: true,
  });
  const popupTarget = await until(async () => (await targets()).find(target => target.id === targetId), 'extension popup page');
  const popup = await connect(popupTarget.webSocketDebuggerUrl);
  await until(() => evaluate(popup, 'document.querySelector("#minDelayMs")?.value === "70"'), 'popup settings');
  await evaluate(popup, `(() => {
    const profile = document.querySelector('#profile');
    profile.value = 'steady';
    profile.dispatchEvent(new Event('change'));
    document.querySelector('#seed').value = 'popup seed';
    document.querySelector('#extendedSentencePauses').checked = true;
    const previewRate = document.querySelector('#previewRate');
    previewRate.value = '0.65';
    previewRate.dispatchEvent(new Event('input'));
    document.querySelector('#settings-form').requestSubmit();
  })()`);
  await until(() => evaluate(popup, 'document.querySelector("#status").textContent === "Saved."'), 'settings save');
  const saved = await evaluate(popup, 'chrome.storage.local.get("settings").then(data => data.settings)');
  assert.equal(saved.seed, 'popup seed');
  assert.equal(saved.profile, 'steady');
  assert.equal(saved.minDelayMs, 120);
  assert.equal(saved.extendedSentencePauses, true);
  assert.equal(saved.previewRate, 0.65);
  assert.equal(await evaluate(popup, 'document.querySelector("#previewRateValue").value'), '65%');
  assert.equal(await evaluate(popup, 'document.querySelector("#previewRate").disabled'), true);
  assert.equal(await evaluate(popup, 'document.querySelector("#typoRate").disabled'), true);
  await control('Target.activateTarget', { targetId: page.id });
  const tabId = await evaluate(popup, 'chrome.tabs.query({active: true, currentWindow: true}).then(tabs => tabs[0].id)');
  await until(() => evaluate(tab, 'document.querySelector("[data-man-typer-target]") !== null'), 'saved editable focus');

  const send = (type, text) => evaluate(popup, `chrome.runtime.sendMessage(${JSON.stringify({ type, tabId, text })})`);
  const configure = (settings) => evaluate(popup, `chrome.storage.local.set(${JSON.stringify({ settings })})`);
  const finish = () => until(async () => {
    const state = await send('get-typing-state');
    return state.running ? false : state;
  }, 'playback completion');
  const value = () => evaluate(tab, 'document.querySelector("textarea").value');

  const mixed = 'testing better words, café e\u0301 👩🏽‍💻 🇨🇦\n\tDone.';
  const settings = { seed: 'demo', typoRate: 0.4, pauseIntensity: 0, minDelayMs: 5, maxDelayMs: 5, correctionDelayMs: 50 };
  assert.ok(createTypingPlan(mixed, settings).some(action => action.type === 'backspace'));
  await configure(settings);
  assert.equal((await send('start-typing', mixed)).running, true);
  assert.equal((await finish()).error, undefined);
  assert.equal(await value(), 'prefix: ' + mixed);

  await configure({ profile: 'steady', minDelayMs: 1000, maxDelayMs: 1000 });
  await evaluate(tab, 'document.querySelector("textarea").value = ""');
  await send('start-typing', 'ABCD');
  await until(async () => (await value()) === 'A', 'first insertion');
  assert.equal((await send('stop-typing')).running, false);
  await configure({ profile: 'steady', minDelayMs: 5, maxDelayMs: 5 });
  await send('start-typing', 'XYZ');
  assert.equal((await finish()).error, undefined);
  assert.equal(await value(), 'AXYZ');

  await send('start-typing', 'stale');
  await send('start-typing', 'also stale');
  await send('start-typing', 'new');
  assert.equal((await finish()).error, undefined);
  assert.equal(await value(), 'AXYZnew');

  await evaluate(tab, 'document.querySelector("textarea").value = ""');
  await send('start-typing', 'line 1\r\nline 2');
  assert.equal((await finish()).error, undefined);
  assert.equal(await value(), 'line 1\nline 2');

  const previewText = 'An abundant test. Next.';
  await configure({
    seed: '6', minDelayMs: 5, maxDelayMs: 5, previewRate: 0.33, extendedSentencePauses: true,
  });
  await evaluate(tab, `(() => {
    const editor = document.querySelector('textarea');
    editor.value = '';
    window.editHistory = [];
    editor.addEventListener('input', event => {
      window.editHistory.push({ value: editor.value, type: event.inputType, at: performance.now() });
    });
  })()`);
  await send('start-typing', previewText);
  await until(async () => (await value()) === 'An plentiful', 'temporary substitute from the expanded table');
  await until(async () => (await value()) === 'An abundant test. ', 'restored word and pending sentence pause');
  const pauseObservedAt = performance.now();
  assert.equal((await finish()).error, undefined);
  assert.ok(performance.now() - pauseObservedAt >= 1400, 'next sentence should wait through the extended pause');
  assert.equal(await value(), previewText);

  const edits = await evaluate(tab, 'window.editHistory');
  const lastErase = edits.findIndex(edit => edit.type === 'deleteContentBackward' && edit.value === 'An ');
  assert.ok(lastErase >= 0, 'substitute should be completely erased before restoration');
  assert.ok(edits[lastErase + 1].at - edits[lastErase].at >= 150, 'restoration should wait after erasing');

  const rateText = 'We begin a quick review and finish it today.';
  await configure({ seed: '33-percent', minDelayMs: 5, maxDelayMs: 5, pauseIntensity: 0, previewRate: 0.33 });
  await evaluate(tab, 'document.querySelector("textarea").value = ""; window.editHistory = []');
  await send('start-typing', rateText);
  assert.equal((await finish()).error, undefined);
  assert.equal(await value(), rateText);
  const rateEdits = await evaluate(tab, 'window.editHistory');
  const previews = rateEdits.filter((edit, index) =>
    edit.type === 'deleteContentBackward' && rateEdits[index - 1]?.type !== 'deleteContentBackward',
  );
  assert.equal(previews.length, 3, '33% should preview three of the nine words');

  await evaluate(tab, 'document.querySelector("textarea").remove()');
  await send('start-typing', 'no target');
  assert.match((await finish()).error, /Focus an editable field/);
  await tab('Page.navigate', { url: new URL('embedded', fixture).href });
  await until(() => evaluate(tab, 'document.activeElement?.localName === "iframe"'), 'focused iframe');
  await send('start-typing', 'Embedded 👩🏽‍💻');
  assert.equal((await finish()).error, undefined);
  assert.equal(await evaluate(tab, 'document.querySelector("iframe").contentDocument.querySelector("textarea").value'), 'Embedded 👩🏽‍💻');
  console.log('Chromium integration passed: settings, focus, Unicode, correction, cancellation, restart, CRLF normalization, missing target, embedded editor, sentence pauses and temporary word changes.');
} finally {
  sockets.forEach(socket => socket.close());
  if (browser.pid && browser.exitCode === null && browser.signalCode === null) {
    const exited = once(browser, 'exit');
    browser.kill();
    await exited;
  }
  server.closeAllConnections();
  server.close();
  await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
}
