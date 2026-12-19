import test from 'node:test';
import assert from 'node:assert/strict';
import { extractVideo, parseVideoUrl } from '../extension/lib/bilibili.js';
import { fetchJson } from '../extension/lib/transport.js';
import { assertCurrent, extractTab } from '../extension/tab.js';

// Offline fixtures exercise response shapes and failures only. Live exports are in exports/.
const bvid = 'BV1qW4y1a7fU';
const href = `https://www.bilibili.com/video/${bvid}/?p=2&spm_id_from=discard#position`;
const view = {
  bvid, aid: 123, state: 0, rights: {}, title: '单元测试', duration: 100, cid: 11,
  pages: [{ page: 1, cid: 11, duration: 40, part: 'A' }, { page: 2, cid: 22, duration: 60, part: 'B' }],
};
const cdn = '//aisubtitle.hdslb.com/bfs/ai_subtitle/prod/';
const ai = {
  lan: 'ai-zh', lan_doc: '中文（自动生成）', ai_type: 0, type: 1, ai_status: 2,
  subtitle_url: cdn + '12322' + 'a'.repeat(32) + '?temporary=discard',
};
const translation = { ...ai, lan: 'ai-en', lan_doc: '英语（自动翻译）', ai_type: 1 };
const manual = { lan: 'zh-Hans', type: 0, ai_type: 0, lan_doc: '中文' };
const body = [{ from: 1.02, to: 2.09, content: ' 保留原文 ' }];
const data = value => ({ json: { code: 0, data: value } });
const list = (subtitles, fields = {}) => data({ subtitle: { subtitles }, ...fields });

function sequence(...replies) {
  const calls = [];
  const request = async url => {
    calls.push(url);
    assert.ok(replies.length, 'unexpected extra request');
    return replies.shift();
  };
  return { calls, request };
}

test('recognize HTTPS BV and av pages, reject ambiguous parts and unrelated links', () => {
  assert.deepEqual(parseVideoUrl(href), { id: bvid, page: 2 });
  assert.deepEqual(parseVideoUrl('https://m.bilibili.com/video/av123'), { id: 'av123', page: 1 });
  for (const value of [undefined, 'not a url', href.replace('www.', 'www.fake.'),
    href.replace('com/', 'com.example/'), href.replace('https:', 'http:'), href.replace('video/', 'list/'),
    href.replace(bvid, 'BVx'), href.replace('www.', 'x@www.')]) {
    assert.throws(() => parseVideoUrl(value), { code: 'NOT_VIDEO' });
  }
  for (const p of ['0', '-1', '1.5', '2&p=1', '', '99999999999999999']) {
    assert.throws(() => parseVideoUrl(href.replace('p=2', 'p=' + p)), { code: 'INVALID_PART' });
  }
});

test('P2 uses its own cid and duration, skips translations, never exports signed URLs or tracking parameters', async () => {
  const fake = sequence(data(view), list([translation, manual, ai]), { json: { body } });
  const video = await extractVideo(href, fake);
  assert.equal(fake.calls[0], `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`);
  assert.equal(fake.calls[1], 'https://api.bilibili.com/x/v2/dm/view?aid=123&oid=22&type=1');
  assert.equal(fake.calls[2], 'https:' + ai.subtitle_url);
  assert.deepEqual(video, {
    title: view.title, bvid, url: `https://www.bilibili.com/video/${bvid}/?p=2`, duration: 60,
    part: { page: 2, total: 2, title: 'B', cid: 22 }, language: 'ai-zh',
    subtitles: [{ id: 1, start: 1.02, end: 2.09, text: ' 保留原文 ' }],
  });
  assert.doesNotMatch(JSON.stringify(video), /discard|hdslb|subtitle_url/);
});

test('av resolution and player fallback when dm returns null', async () => {
  const track = { ...ai, lan: 'ai-ja', lan_doc: '日文（自动生成）', subtitle_url: 'http:' + ai.subtitle_url };
  const fake = sequence(data(view), list(null), list([track], { bvid, aid: 123, cid: 22 }), { json: { body } });
  const video = await extractVideo(href.replace(bvid, 'av123'), fake);
  assert.match(fake.calls[0], /view\?aid=123$/);
  assert.equal(fake.calls[2], `https://api.bilibili.com/x/player/wbi/v2?bvid=${bvid}&cid=22`);
  assert.equal(fake.calls[3], 'https:' + ai.subtitle_url);
  assert.equal(video.bvid, bvid);
  assert.equal(video.language, 'ai-ja');
});

const failures = [
  ['NO_SUBTITLES', [list(null), list([], { need_login_subtitle: false })]],
  ['LOGIN_REQUIRED', [list([]), list([], { need_login_subtitle: true })]],
  ['LOGIN_REQUIRED', [list([ai], { need_login_subtitle: true })]],
  ['NO_AI', [list([manual, translation, { ...translation, ai_type: 0 }, { ...translation, lan_doc: '日本語' }])]],
  ['NO_AI', [list([{ ...ai, type: 0 }])]],
  ['NO_URL', [list([{ ...ai, subtitle_url: '' }])]],
  ['LOCKED', [list([{ ...ai, is_lock: true }])]],
  ['MISMATCH', [list([ai], { cid: 11 })]],
  ['MISMATCH', [list([{ ...ai, subtitle_url: cdn + '12311' + 'f'.repeat(32) }])]],
  ['UNSUPPORTED_URL', [list([{ ...ai, subtitle_url: '//aisubtitle.hdslb.com.example/bfs/ai_subtitle/abc' }])]],
  ['UNSUPPORTED_URL', [list([{ ...ai, subtitle_url: 'file:///tmp/subtitle' }])]],
  ['INVALID_TRACKS', [data({})]],
  ['EMPTY_BODY', [list([ai]), { json: { body: [] } }]],
  ['DENIED', [{ status: 403 }]],
  ['RATE_LIMIT', [{ status: 429 }]],
  ['RATE_LIMIT', [{ json: { code: -352 } }]],
  ['LOGIN_REQUIRED', [{ json: { code: -101 } }]],
  ['TIMEOUT', [{ failure: 'TIMEOUT' }]],
  ['NETWORK', [{ failure: 'NETWORK' }]],
  ['BAD_JSON', [{ failure: 'BAD_JSON' }]],
  ['HTTP_ERROR', [{ status: 503 }]],
];
for (const [index, [code, replies]] of failures.entries()) {
  test(`failure case ${index + 1} stops at ${code}`, async () => {
    const fake = sequence(data(view), ...replies);
    await assert.rejects(extractVideo(href, fake), { code });
    assert.equal(fake.calls.length, 1 + replies.length);
  });
}

test('do not request a track for a restricted, missing or mismatched part', async () => {
  for (const [fields, code] of [
    [{ rights: { pay: 1 } }, 'RESTRICTED'], [{ is_upower_exclusive: true }, 'RESTRICTED'],
    [{ state: -1 }, 'RESTRICTED'], [{ rights: { is_stein_gate: 1 } }, 'INTERACTIVE'],
    [{ bvid: 'BV1A4iXBGEnM' }, 'MISMATCH'], [{ pages: [view.pages[0]] }, 'INVALID_PART'],
    [{ pages: [view.pages[0], { ...view.pages[1], duration: null }] }, 'INVALID_VIDEO'],
  ]) {
    const fake = sequence(data({ ...view, ...fields }));
    await assert.rejects(extractVideo(href, fake), { code });
    assert.equal(fake.calls.length, 1);
  }
});

test('credentials only accompany API requests and network errors omit sensitive URLs', async t => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    seen.push(options);
    if (seen.length === 2) throw new TypeError('failed to fetch ' + url);
    return Response.json({ code: 0 });
  });
  assert.deepEqual(await fetchJson('https://api.bilibili.com/x/web-interface/view'), { json: { code: 0 } });
  assert.deepEqual(await fetchJson('https:' + ai.subtitle_url), { failure: 'NETWORK' });
  assert.deepEqual(seen.map(options => options.credentials), ['include', 'omit']);
  assert.ok(seen.every(options => options.redirect === 'error' && options.cache === 'no-store'));
});

test('the injected request is bound to the original document and part', async t => {
  const tab = { id: 9, url: href, active: true };
  let current = tab;
  const fake = sequence(data(view), list([ai]), { json: { body } });
  const injected = [];
  globalThis.chrome = {
    tabs: { get: async () => current },
    scripting: {
      async executeScript({ target, world, args, func }) {
        assert.equal(world, 'ISOLATED');
        assert.equal(func, fetchJson);
        injected.push(target);
        return [{ documentId: 'original', result: await fake.request(...args) }];
      },
    },
  };
  t.after(() => { delete globalThis.chrome; });
  assert.equal((await extractTab(tab)).subtitles.length, 1);
  assert.deepEqual(injected, [{ tabId: 9 }, ...Array(2).fill({ tabId: 9, documentIds: ['original'] })]);
  current = { ...tab, url: href.replace('p=2', 'p=1') };
  await assert.rejects(assertCurrent(tab), { code: 'PAGE_CHANGED' });
  await assert.rejects(extractTab(tab), { code: 'PAGE_CHANGED' });
  assert.equal(injected.length, 3);
});
