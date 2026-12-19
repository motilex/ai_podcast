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

const mockSummary = process.argv.includes('--mock-summary');
const [url = 'https://www.bilibili.com/video/BV1Y5UYzQErF/', referenceDir] =
  process.argv.slice(2).filter(arg => arg !== '--mock-summary');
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
  assert.ok(!exceptionDetails, 'Unable to inspect the extension panel');
  return result.value;
}

async function checkDownloads(ui, start) {
  assert.ok(await evaluate(ui, "document.querySelectorAll('footer button:enabled').length === 2"), 'Export disabled');
  for (const format of ['json', 'txt']) {
    await evaluate(ui, `document.getElementById('${format}').click()`);
    const name = await until(format, async () => (await readdir(downloads)).find(n => n.endsWith('.' + format)));
    if (referenceDir) {
      const reference = await readFile(join(referenceDir, name));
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
  return video;
}

// Mock only Chrome's native transport in this isolated test panel, never in the extension.
async function checkSummary(ui, session, video) {
  const cue = video.subtitles.find(segment => segment.start > 5);
  assert.ok(cue, 'Choose a sample with a subtitle after 5 seconds');
  const panel = expression => evaluate(ui, expression);
  assert.ok(await panel(`
    globalThis.mockNative = (name, request) => new Promise(resolve => {
      globalThis.sent = { name, request };
      globalThis.reply = resolve;
    });
    chrome.runtime.sendNativeMessage = mockNative;
    chrome.runtime.sendNativeMessage === mockNative
  `), 'Could not install isolated mock');
  const click = "document.querySelector('#summarize').click()";
  await panel(click);
  const sent = await until('native request', () => panel('globalThis.sent'));
  assert.equal(sent.name, 'com.ai_podcast.harness');
  const { bvid, title, duration } = video;
  assert.deepEqual(sent.request, { action: 'summarize', video: { bvid, title, duration }, segments: video.subtitles });
  assert.ok(await panel("document.querySelector('#summarize:disabled[aria-busy=true]') !== null"));
  await panel("reply({success:false, error:'模拟错误'}); delete globalThis.reply");
  await until('retry', () => panel(
    "document.querySelector('#summary-status').textContent === '模拟错误' && !document.querySelector('#summarize').disabled"
  ));
  await panel(click);
  await until('second request', () => panel('!!globalThis.reply'));
  const result = {
    success: true, core_idea: '模拟核心观点', session_id: 'session-smoke',
    sections: [{ title: '模拟标题', content: '模拟内容', references: [
      { segment_id: cue.id, description: '点击定位原字幕' },
    ] }],
  };
  await panel('reply(' + JSON.stringify(result) + ')');
  await until('summary', () => panel("document.querySelector('#core-idea').textContent === '模拟核心观点'"));
  assert.equal(await panel("document.querySelector('article p').textContent"), '模拟内容');
  const player = "document.querySelector('.bpx-player-video-wrap :is(video, bwp-video), #bilibili-player :is(video, bwp-video)')";
  await until('player metadata', () => evaluate(session, player + '?.readyState > 0'));
  await evaluate(session, player + '.pause()');
  await panel("document.querySelector('.reference').click()");
  await until('seek to original subtitle', async () => {
    const error = await panel("document.querySelector('.seek-error')?.textContent");
    assert.ok(!error, error);
    return Math.abs(await evaluate(session, player + '.currentTime') - cue.start) < 0.05;
  });
  console.log('Mock Host: request, wait, error, retry, summary and reference seek passed', cue.id, cue.start);

  // A late response cannot repopulate the panel after the active video has changed.
  await panel('delete globalThis.reply; ' + click);
  await until('pending reply', () => panel('!!globalThis.reply'));
  const other = await call('Target.createTarget', { url: 'about:blank' });
  await call('Target.activateTarget', { targetId: other.targetId });
  await until('tab switch', () => panel("document.querySelector('#summary').hidden"));
  await panel('reply(' + JSON.stringify(result) + ')');
  assert.ok(await panel("document.querySelector('#summary').hidden && document.querySelector('#summarize').disabled"));
  console.log('Ignored late response after switching tabs');
}

try {
  await once(chrome, 'spawn');
  console.log((await call('Browser.getVersion')).product);
  const { id } = await call('Extensions.loadUnpacked', { path: resolve('extension') });
  console.log('Extension origin:', 'chrome-extension://' + id + '/');
  await call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  const page = await until('blank tab', async () => (await targets()).find(t => t.type === 'page'));
  const session = await attach(page.targetId);
  await call('Network.enable', {}, session);
  if (!mockSummary) {
    await call('Network.setBlockedURLs', { urls: ['*.m4s*', '*.mp4*', '*.flv*', '*.mp3*'] }, session);
  }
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
  const panel = await until('side panel', async () => (await targets()).find(t =>
    t.url === `chrome-extension://${id}/sidepanel.html`));
  const ui = await attach(panel.targetId);
  const status = await until('subtitles', async () => evaluate(ui,
    `document.querySelector('#retry')?.disabled === false && document.querySelector('#status').textContent`), 65000);
  console.log(status);
  if (referenceDir === '--no-subtitles') {
    assert.match(status, /未提供当前分 P 的字幕/);
    assert.equal(await evaluate(ui, "document.querySelectorAll('footer button:disabled, #summarize:disabled').length"), 3);
    assert.deepEqual(await readdir(downloads), []);
    console.log('No downloads, export and summary buttons disabled');
  } else {
    const video = await checkDownloads(ui, start);
    if (mockSummary) await checkSummary(ui, session, video);
  }
} finally {
  if (chrome.pid && chrome.exitCode === null) {
    await call('Browser.close').catch(() => chrome.kill());
    await closed;
  }
  await rm(temp, { recursive: true, force: true, maxRetries: 3 });
}
