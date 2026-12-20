// Optional end-to-end check. Only uses a new, temporary Chrome profile over a private pipe.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseVideoUrl } from '../extension/lib/bilibili.js';
import { toText } from '../extension/lib/subtitles.js';

const mockAsr = process.argv.includes('--mock-asr');
const mockSummary = mockAsr || process.argv.includes('--mock-summary');
const realAsr = process.argv.includes('--real-asr');
if (realAsr) assert.equal(process.argv.length, 3, 'Use --real-asr alone for the short, unpaid test');
const [url = mockAsr ? 'https://www.bilibili.com/video/BV1S9UBz8EFj/' : 'https://www.bilibili.com/video/BV1Y5UYzQErF/', referenceDir] =
  realAsr ? ['https://www.bilibili.com/video/BV1U441197iJ/?p=28'] :
    process.argv.slice(2).filter(arg => !['--mock-asr', '--mock-summary'].includes(arg));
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
  assert.ok(!exceptionDetails, exceptionDetails?.exception?.description ?? 'Unable to inspect Chrome test context');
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

// Substitute only in a private copy. Remove nativeMessaging as a second guard
// against contacting a real host during a test, even if a fixture breaks.
async function extensionPath() {
  if (!mockSummary) return resolve('extension');
  const dir = join(temp, 'extension');
  await cp(resolve('extension'), dir, { recursive: true, filter: file => !mockAsr || file !== resolve('extension/asr') });
  const manifestFile = join(dir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  manifest.permissions = manifest.permissions.filter(item => item !== 'nativeMessaging');
  await writeFile(manifestFile, JSON.stringify(manifest));
  const sw = join(dir, 'background.js');
  const source = await readFile(sw, 'utf8');
  assert.match(source, /chrome\.runtime\.connectNative/);
  await cp('scripts/fixtures/native.js', join(dir, 'mock-native.js'));
  await writeFile(sw, "import { mockNative } from './mock-native.js';\n" +
    source.replace('chrome.runtime.connectNative', 'mockNative'));
  if (mockAsr) await cp('scripts/fixtures/asr.js', join(dir, 'asr/index.js'));
  return dir;
}

let id, ui;
const panel = expression => evaluate(ui, expression);
const pageOf = async file => until(file, async () =>
  (await targets()).find(t => t.url === 'chrome-extension://' + id + '/' + file));
const click = selector => panel(`document.querySelector('${selector}').click()`);
const waitPanel = (label, expression) => until(label, () => panel(expression));
const waitStatus = text => waitPanel(text, `document.querySelector('#summary-status').textContent.includes('${text}')`);

async function openPanel(tab) {
  await call('Extensions.triggerAction', { id, targetId: tab.targetId });
  ui = await attach((await pageOf('sidepanel.html')).targetId);
  // The target can be announced before the new document has an execution context.
  // Wait on a read only, never retry a click or a task request.
  await until('sidebar document', async () => {
    try {
      return await panel("document.readyState !== 'loading' && !!document.getElementById('summary-status')");
    } catch (error) {
      if (error.message.includes('Cannot find default execution context')) return false;
      throw error;
    }
  });
}

async function checkPanel() {
  const brand = await panel("chrome.runtime.getManifest().name");
  assert.equal(brand, 'ClipNotes');
  assert.equal(await panel("document.querySelector('h1').textContent.trim()"), brand);
  assert.equal(await panel("document.title"), brand);
  assert.deepEqual(await panel(`Promise.all([...document.images].map(async img => {
    await img.decode();
    return [img.getAttribute('src'), img.alt, img.naturalWidth, img.naturalHeight];
  }))`), [
    ['pixels/player.svg', '', 48, 40], ['pixels/captions.svg', '', 36, 28],
    ['pixels/assistant.svg', '', 64, 60],
  ]);
  assert.ok(await panel("getComputedStyle(document.querySelector('h1 span')).maskImage.includes('wordmark.svg')"));
  const tip = await panel("document.querySelector('#tip-text').innerText");
  assert.ok(tip);
  await panel("document.querySelector('#next-tip').focus()");
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key }, ui);
  await call('Input.dispatchKeyEvent', { type: 'char', ...key, text: '\r', unmodifiedText: '\r' }, ui);
  await call('Input.dispatchKeyEvent', { type: 'keyUp', ...key }, ui);
  assert.notEqual(await panel("document.querySelector('#tip-text').innerText"), tip);
  assert.ok(await panel("document.activeElement.matches('#next-tip:focus-visible')"));
  assert.ok(await panel("document.querySelector('#note').innerText.includes('费用') && !document.querySelector('#note').hidden"));

  const colors = [];
  for (const value of ['light', 'dark']) {
    await call('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-color-scheme', value },
      { name: 'prefers-reduced-motion', value: 'reduce' },
    ] }, ui);
    await waitPanel(value, `matchMedia('(prefers-color-scheme: ${value})').matches && matchMedia('(prefers-reduced-motion: reduce)').matches`);
    colors.push(await panel('getComputedStyle(document.documentElement).backgroundColor'));
    assert.equal(await panel('document.getAnimations().length'), 0);
    assert.ok(await panel('document.documentElement.scrollWidth <= innerWidth'));
  }
  assert.notEqual(colors[0], colors[1]);
  console.log('ClipNotes: name, pixel assets, keyboard tips, cost notice, system themes and reduced motion passed');
}

// Close the real sidebar, activate a different tab, then return to the video.
async function reopen(tab, pageId, worker, runner) {
  const windowId = await panel('chrome.windows.getCurrent().then(win => win.id)');
  await evaluate(worker, 'chrome.sidePanel.close({windowId:' + windowId + '})');
  await until('panel closed', async () => !(await targets()).some(t => t.url.endsWith('/sidepanel.html')));
  const other = await call('Target.createTarget', { url: 'about:blank' });
  await call('Target.activateTarget', { targetId: other.targetId });
  const original = (await pageOf('background.js')).targetId;
  await call('Target.detachFromTarget', { sessionId: worker });
  const pageSession = await attach(pageId);
  await call('ServiceWorker.enable', {}, pageSession);
  await call('ServiceWorker.stopAllWorkers', {}, pageSession);
  await until('worker shutdown', async () => !(await targets()).some(t => t.targetId === original));
  await evaluate(runner, 'asrTest.progress()');
  await call('Target.activateTarget', { targetId: pageId });
  await openPanel(tab);
}

async function checkAsr(tab, pageId, worker) {
  const runner = await attach((await pageOf('offscreen.html')).targetId);
  const task = expression => evaluate(runner, expression);
  assert.equal(await task('typeof globalThis.asrTest'), 'undefined');
  await click('#summarize');
  await waitStatus('正在下载音频');
  assert.ok(await panel("document.querySelector('#progress:not([value])') !== null"));
  assert.equal(await panel('document.getAnimations().length'), 0);
  await click('#next-tip');
  const chosenTip = await panel("document.querySelector('#tip-text').textContent");
  await task('asrTest.progress()');
  await waitStatus('45%');
  assert.ok(await panel("document.querySelector('progress.pixel-meter').value === 0.45"));
  assert.equal(await panel("document.querySelector('#tip-text').textContent"), chosenTip);
  await click('#cancel');
  await waitStatus('任务已取消');
  assert.equal(await task('asrTest.cancelled'), 1);
  await click('#summarize');
  await waitStatus('正在下载音频');
  await reopen(tab, pageId, worker, runner);
  await waitStatus('45%');
  assert.equal(await panel("document.querySelector('#progress').value"), 0.45);
  assert.equal(await task('asrTest.calls'), 2);
  const input = await task('asrTest.video');
  assert.equal(input.bvid, expected.id);
  assert.ok(input.cid > 0);
  assert.deepEqual(Object.keys(input).sort(), ['bvid', 'cid', 'duration', 'title', 'url']);
  await task('asrTest.finish()');
  await waitStatus('正在生成总结');
  console.log('Mock ASR: unknown progress, cancel, reopen at 45%, original video identity passed');
}

// Load the checkout directly. Block the summary port in this disposable browser
// before clicking, so even a machine with a registered native host cannot bill.
async function checkRealAsr() {
  const worker = await attach((await pageOf('background.js')).targetId);
  const runner = await attach((await pageOf('offscreen.html')).targetId);
  const task = expression => evaluate(runner, expression);
  const host = expression => evaluate(worker, expression);
  assert.ok(await host(`
    for (const api of ['connectNative', 'sendNativeMessage']) {
      Object.defineProperty(chrome.runtime, api, { value: undefined, configurable: false });
    }
    !chrome.runtime.connectNative && !chrome.runtime.sendNativeMessage
  `));
  assert.ok(await task(`
    Object.defineProperty(chrome.runtime, 'connect', {
      get() { throw Error('ASR smoke stopped before Harness'); }, configurable: false
    });
    globalThis.stages = [];
    globalThis.monitor = new BroadcastChannel('ai-podcast-jobs');
    monitor.onmessage = ({data}) => stages.push([data.stage, data.progress]);
    crossOriginIsolated && typeof Worker === 'function' && typeof OfflineAudioContext === 'function'
  `));
  await click('#summarize');
  await waitStatus('正在下载音频');
  await click('#cancel');
  await waitStatus('任务已取消');
  assert.ok(await panel("document.querySelector('#json').disabled"));
  const rule = await host("chrome.declarativeNetRequest.getSessionRules().then(rules => rules.find(r => r.id === 122))");
  assert.deepEqual(rule.condition.initiatorDomains, [id]);
  assert.deepEqual(rule.condition.requestDomains, ['bilivideo.com']);
  assert.deepEqual(rule.condition.resourceTypes, ['xmlhttprequest']);
  assert.deepEqual(rule.condition.requestMethods, ['get']);
  assert.equal(rule.condition.urlFilter, '|https://');
  assert.deepEqual(rule.action.requestHeaders, [{ header: 'referer', operation: 'set', value: 'https://www.bilibili.com/' }]);
  console.log('Real ASR: cancelled, isolated offscreen context and scoped audio rule verified');

  await task('stages.length = 0');
  await click('#summarize');
  await until('short transcription', () => panel("document.querySelector('#summary-status').textContent === '任务失败'"), 180000);
  assert.equal(await panel("document.querySelector('#detail').textContent"), 'ASR smoke stopped before Harness');
  const stages = await task('stages');
  for (const name of ['downloading', 'loading_model', 'decoding', 'transcribing', 'transcribed']) {
    assert.ok(stages.some(([stage, progress]) => stage === name && progress === 1), name);
  }
  assert.match(await panel("document.querySelector('#status').textContent"), /本地转写 · en/);
  await host('chrome.offscreen.closeDocument()');
  await click('#retry');
  await waitPanel('persisted ASR transcript', "document.querySelector('#status').textContent.includes('本地转写 · en') && !document.querySelector('#json').disabled");
  console.log('Real Whisper stages complete, stopped before Harness, restored from IndexedDB',
    await panel("document.querySelector('#status').textContent"));
}

async function checkSummary(session, video, worker) {
  const host = expression => evaluate(worker, expression);
  const cue = video.subtitles.find(segment => segment.start > 5);
  assert.ok(cue, 'Choose a sample with a subtitle after 5 seconds');
  if (!mockAsr) await click('#summarize');
  const sent = await until('native request', () => host('globalThis.nativeTest?.sent'));
  assert.equal(sent.name, 'com.ai_podcast.harness');
  const { bvid, title, duration } = video;
  assert.deepEqual(sent.request, { action: 'summarize', video: { bvid, title, duration }, segments: video.subtitles });
  await waitStatus('正在生成总结');
  assert.ok(await panel("document.querySelector('#summarize:disabled[aria-busy=true]') !== null"));
  await host("nativeTest.reply({success:false, error:'模拟错误'})");
  await waitStatus('任务失败');
  assert.equal(await panel("document.querySelector('#detail').textContent"), '模拟错误');
  await click('#summarize');
  await until('second request', () => host('nativeTest.calls === 2'));
  assert.deepEqual(await host('nativeTest.sent'), sent);
  const result = {
    success: true, core_idea: '模拟核心观点', session_id: 'session-smoke',
    sections: [{ title: '用于检查窄侧栏中章节编号和多行标题排版的长标题', content: '模拟内容', references: [
      { segment_id: cue.id, description: '点击定位原字幕' },
    ] }],
  };
  await host('nativeTest.reply(' + JSON.stringify(result) + ')');
  await waitStatus('总结完成');
  assert.equal(await panel("document.querySelector('#core-idea').textContent"), '模拟核心观点');
  assert.equal(await panel("document.querySelector('article p').textContent"), '模拟内容');
  assert.equal(await panel("document.querySelector('#summary-meta').textContent"), '1 节 · 1 条引用');
  assert.ok(await panel(`(() => {
    const number = document.createRange();
    number.selectNodeContents(document.querySelector('article h2 span'));
    return number.getClientRects().length === 1 && document.documentElement.scrollWidth <= innerWidth;
  })()`));
  const player = "document.querySelector('.bpx-player-video-wrap :is(video, bwp-video), #bilibili-player :is(video, bwp-video)')";
  await until('player metadata', () => evaluate(session, player + '?.readyState > 0'));
  await evaluate(session, player + '.pause()');
  await click('.reference');
  await until('seek to original subtitle', async () => {
    const error = await panel("document.querySelector('.seek-error')?.textContent");
    assert.ok(!error, error);
    return Math.abs(await evaluate(session, player + '.currentTime') - cue.start) < 0.05;
  });
  console.log('Mock host: v0.1, wait, failure, transcript reuse, retry and seek passed', cue.id, cue.start);

  // Drop in-memory task state to prove a new runner recovers from IndexedDB.
  await host('chrome.offscreen.closeDocument()');
  await click('#retry');
  await waitPanel('cached summary', "document.querySelector('#detail').textContent.includes('已读取本地总结缓存') && !document.querySelector('#summary').hidden");
  assert.equal(await panel("document.querySelector('#core-idea').textContent"), '模拟核心观点');
  await click('#summarize');
  assert.equal(await host('nativeTest.calls'), 2);
  await click('#clear');
  await waitPanel('cache cleared', "document.querySelector('#status').textContent.includes('已清除')");
  assert.ok(await panel("document.querySelector('#summary').hidden && document.querySelector('#json').disabled"));
  console.log('New background document restored the summary without a request and cleared this part');
}

try {
  await once(chrome, 'spawn');
  console.log((await call('Browser.getVersion')).product);
  ({ id } = await call('Extensions.loadUnpacked', { path: await extensionPath() }));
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
  await openPanel(tab);
  const status = await until('subtitles', async () => panel(
    "document.querySelector('#retry')?.disabled === false && document.querySelector('#status').textContent"
  ), 65000);
  console.log(status);
  if (mockSummary) await checkPanel();
  if (referenceDir === '--no-subtitles' || mockAsr || realAsr) {
    assert.match(status, /未提供当前分 P 的独立字幕/);
    assert.match(status, /仅英文原声/);
    assert.equal(await panel("document.querySelectorAll('footer button:disabled').length"), 2);
    assert.equal(await panel("document.querySelector('#summarize').disabled"), false);
    assert.deepEqual(await readdir(downloads), []);
    console.log('No downloads, exports disabled, summarize available');
  }
  if (referenceDir !== '--no-subtitles') {
    if (realAsr) await checkRealAsr();
    if (mockAsr) await checkAsr(tab, page.targetId, await attach((await pageOf('background.js')).targetId));
    const worker = mockSummary ? await attach((await pageOf('background.js')).targetId) : null;
    const video = await checkDownloads(ui, start);
    if (mockSummary) await checkSummary(session, video, worker);
  }
} finally {
  if (chrome.pid && chrome.exitCode === null) {
    await call('Browser.close').catch(() => chrome.kill());
    await closed;
  }
  await rm(temp, { recursive: true, force: true, maxRetries: 3 });
}
