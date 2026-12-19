import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, readSummary, summarize } from '../extension/lib/harness.js';
import { normalizeSubtitles } from '../extension/lib/subtitles.js';
import { seekTab } from '../extension/tab.js';

const video = {
  title: '中文与 English', bvid: 'BV1A4iXBGEnM', duration: 8693,
  part: { page: 2, cid: 123 }, url: 'https://www.bilibili.com/video/BV1A4iXBGEnM/?p=2&extra=discard',
  subtitles: normalizeSubtitles([
    { from: 39.125, to: 41.2, content: '  时间戳\n原文！' },
    { from: 0, to: 2, content: '开头' },
  ]),
};
const response = {
  success: true, core_idea: '测试观点', session_id: 'session-test',
  sections: [{ title: '测试标题', content: '内容', references: [
    { segment_id: 2, description: '第二句', start: 600 },
    { segment_id: 99, description: '不存在' },
  ] }],
};

function withChrome(t, api) {
  globalThis.chrome = api;
  t.after(() => { delete globalThis.chrome; });
}

test('v0.1 sends one whitelisted message, maps original seconds and leaves missing IDs unlinked', async t => {
  const calls = [];
  withChrome(t, { runtime: { sendNativeMessage: async (...args) => {
    calls.push(args);
    return response;
  } } });
  const result = await summarize(video);
  assert.deepEqual(calls, [['com.ai_podcast.harness', {
    action: 'summarize',
    video: { bvid: video.bvid, title: video.title, duration: video.duration },
    segments: [
      { id: 1, start: 0, end: 2, text: '开头' },
      { id: 2, start: 39.125, end: 41.2, text: '  时间戳\n原文！' },
    ],
  }]]);
  assert.equal(result.coreIdea, response.core_idea);
  assert.equal(result.sessionId, response.session_id);
  const [second, missing] = result.sections[0].references;
  assert.deepEqual(second.segment, video.subtitles[1]);
  assert.equal(missing.segment, undefined);
  const extra = { ...video, subtitles: [{ ...video.subtitles[0], internal: 'discard' }] };
  assert.doesNotMatch(JSON.stringify(buildRequest(extra)), /discard/);
});

test('host errors keep their message, malformed responses are rejected', () => {
  const read = value => readSummary(value, video.subtitles);
  assert.throws(() => read({ success: false, error: '本地服务忙' }), { code: 'HARNESS_ERROR', message: '本地服务忙' });
  for (const value of [null, {}, { success: false }, { ...response, sections: {} },
    { ...response, session_id: null }, { ...response, sections: [null] },
    { ...response, sections: [{ title: '', content: '', references: [{ segment_id: '2', description: '' }] }] }]) {
    assert.throws(() => read(value), { code: 'BAD_RESPONSE' });
  }
});

test('Chrome host errors and timeout give actionable failures', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  withChrome(t, { runtime: {} });
  for (const [message, code] of [
    ['Specified native messaging host not found.', 'HOST_MISSING'],
    ['Access to the specified native messaging host is forbidden.', 'HOST_FORBIDDEN'],
    ['Native host has exited.', 'HOST_FAILURE'],
  ]) {
    chrome.runtime.sendNativeMessage = async () => { throw new Error(message); };
    await assert.rejects(summarize(video), { code });
  }
  chrome.runtime.sendNativeMessage = () => new Promise(() => {});
  const pending = summarize(video);
  t.mock.timers.tick(600000);
  await assert.rejects(pending, { code: 'HOST_TIMEOUT' });
});

test('seek keeps fractional seconds and rejects a changed tab, part or player', async t => {
  const tab = { id: 7, windowId: 2, url: video.url, active: true };
  let active = tab;
  let page = tab.url;
  const player = { currentTime: 0, readyState: 1, duration: video.duration };
  let calls = 0;
  withChrome(t, {
    tabs: { get: async () => active },
    scripting: { executeScript: async ({ func, args, target, world }) => {
      calls++;
      assert.deepEqual(target, { tabId: 7 });
      assert.equal(world, 'ISOLATED');
      globalThis.location = { href: page };
      globalThis.document = { querySelector: () => player };
      return [{ result: func(...args) }];
    } },
  });
  t.after(() => { delete globalThis.location; delete globalThis.document; });
  await seekTab(tab, 39.125);
  assert.equal(player.currentTime, 39.125);
  active = { ...tab, active: false };
  await assert.rejects(seekTab(tab, 5), { code: 'PAGE_CHANGED' });
  assert.equal(calls, 1);
  active = tab;
  page = tab.url.replace('p=2', 'p=1');
  await assert.rejects(seekTab(tab, 5), { code: 'PAGE_CHANGED' });
  page = tab.url;
  player.readyState = 0;
  await assert.rejects(seekTab(tab, 0), { code: 'SEEK_FAILED' });
  assert.equal(player.currentTime, 39.125);
});
