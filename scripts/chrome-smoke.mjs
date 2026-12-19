// Optional end-to-end check. Only uses a new, temporary Chrome profile over a private pipe.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseVideoUrl } from '../extension/lib/bilibili.js';
import { toText } from '../extension/lib/subtitles.js';

const url = process.argv[2] ?? 'https://www.bilibili.com/video/BV1Y5UYzQErF/';
const expected = parseVideoUrl(url);
const binary = process.env.CHROME_BIN ?? (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const temp = await mkdtemp(join(tmpdir(), 'bili-smoke-'));
const downloads = join(temp, 'downloads');
await mkdir(downloads);
const chrome = spawn(binary, [
  '--headless', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
  '--mute-audio', '--autoplay-policy=user-gesture-required', '--disable-sync',
  '--user-data-dir=' + join(temp, 'profile'), 'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const closed = once(chrome, 'close');
closed.catch(() => {});

let sequence = 0;
const pending = new Map();
let buffer = '';
chrome.stdio[4].setEncoding('utf8').on('data', chunk => {
  const messages = (buffer + chunk).split('\0');
  buffer = messages.pop();
  for (const message of messages) {
    const { id, error, result } = JSON.parse(message);
    if (!pending.has(id)) continue;
    const waiter = pending.get(id);
    pending.delete(id);
    clearTimeout(waiter.timer);
    if (error) waiter.reject(new Error(`${waiter.method} · ${error.message}`));
    else waiter.resolve(result);
  }
});

function call(method, params = {}, sessionId) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} timeout`));
    }, 15000);
    pending.set(id, { resolve, reject, method, timer });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}

async function until(name, check, timeout = 15000) {
  const start = performance.now();
  do {
    const value = await check();
    if (value) return value;
    await sleep(100);
  } while (performance.now() - start < timeout);
  throw new Error(`Timed out waiting for ${name}`);
}

const targets = async () => (await call('Target.getTargets')).targetInfos;
const attach = async targetId => (await call('Target.attachToTarget', { targetId, flatten: true })).sessionId;
async function evaluate(session, expression) {
  const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
  assert.ok(!exceptionDetails, 'Unable to inspect the extension popup');
  return result.value;
}

async function checkDownloads(ui, start) {
  assert.ok(await evaluate(ui, "document.querySelectorAll('footer button:enabled').length === 2"), 'Export disabled');
  for (const format of ['json', 'txt']) {
    await evaluate(ui, `document.getElementById('${format}').click()`);
    const name = await until(format, async () => (await readdir(downloads)).find(n => n.endsWith('.' + format)));
    if (process.argv[3]) {
      const reference = await readFile(join(process.argv[3], name));
      assert.ok(reference.equals(await readFile(join(downloads, name))), `${name} differs from reference`);
      console.log(name, 'matches reference byte for byte');
    }
  }
  const names = await readdir(downloads);
  const video = JSON.parse(await readFile(join(downloads, names.find(n => n.endsWith('.json'))), 'utf8'));
  assert.ok(video.subtitles.length > 0);
  assert.equal(video.part.page, expected.page);
  if (expected.id.startsWith('BV')) assert.equal(video.bvid, expected.id);
  assert.equal(await readFile(join(downloads, names.find(n => n.endsWith('.txt'))), 'utf8'), toText(video));
  console.log(video.bvid, video.part, `${Math.round(performance.now() - start)} ms including downloads and checks`);
}

try {
  await once(chrome, 'spawn');
  console.log((await call('Browser.getVersion')).product);
  const { id } = await call('Extensions.loadUnpacked', { path: resolve('extension') });
  await call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  const page = await until('blank tab', async () => (await targets()).find(t => t.type === 'page'));
  const session = await attach(page.targetId);
  await call('Network.enable', {}, session);
  await call('Network.setBlockedURLs', { urls: ['*.m4s*', '*.mp4*', '*.flv*', '*.mp3*'] }, session);
  const navigation = await call('Page.navigate', { url }, session);
  assert.ok(!navigation.errorText, navigation.errorText);
  await until('Bilibili video page', async () => (await targets()).find(t =>
    t.targetId === page.targetId && t.url.startsWith('https://www.bilibili.com/video/') && t.title.includes('哔哩哔哩')));
  await until('page load', async () => evaluate(session, 'document.readyState === "complete"'));
  await call('Target.activateTarget', { targetId: page.targetId });
  const start = performance.now();
  const tabs = await call('Target.getTargets', { filter: [{ type: 'tab' }] });
  const tab = tabs.targetInfos.find(t => t.url.startsWith('https://www.bilibili.com/video/'));
  assert.ok(tab, 'Missing video tab');
  await call('Extensions.triggerAction', { id, targetId: tab.targetId });
  const popup = await until('popup', async () => (await targets()).find(t =>
    t.url === `chrome-extension://${id}/popup.html`));
  const ui = await attach(popup.targetId);
  const status = await until('subtitles', async () => evaluate(ui,
    `document.querySelector('#retry')?.disabled === false && document.querySelector('#status').textContent`), 65000);
  console.log(status);
  if (process.argv[3] === '--no-subtitles') {
    assert.match(status, /未提供当前分 P 的字幕/);
    assert.equal(await evaluate(ui, "document.querySelectorAll('footer button:disabled').length"), 2);
    assert.deepEqual(await readdir(downloads), []);
    console.log('No downloads, both export buttons disabled');
  } else {
    await checkDownloads(ui, start);
  }
} finally {
  if (chrome.pid && chrome.exitCode === null) {
    await call('Browser.close').catch(() => chrome.kill());
    await closed;
  }
  await rm(temp, { recursive: true, force: true, maxRetries: 3 });
}
