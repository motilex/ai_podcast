import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchSubtitles } from '../extension/lib/bilibili.js';
import { decodeTracks, webTracks } from '../extension/lib/web-tracks.js';

const video = { bvid: 'BV1QsYP67ELq', part: { cid: 456 } };
const context = { aid: 123, video };
const endpoint = '//aisubtitle.hdslb.com/bfs/ai_subtitle/prod/';
const hash = 'a'.repeat(32);
const native = { lan: 'ai-zh', type: 1, ai_type: 0, subtitle_url: endpoint + '123456' + hash };
const translated = { lan: 'ai-en', type: 1, ai_type: 1, subtitle_url: endpoint + hash };
const cc = { lan: 'en-US', type: 0, subtitle_url: '//aisubtitle.hdslb.com/bfs/subtitle/' + hash + '.json' };
function read(dm, player = [], web = [], observed = null) {
  return fetchSubtitles(context, async url => {
    if (url.startsWith('https://aisubtitle.')) {
      return { json: { body: [{ from: 0.5, to: 1, content: ' test ' }] } };
    }
    const data = { subtitle: { subtitles: url.includes('/dm/view') ? dm : player } };
    return { json: { code: 0, data } };
  }, {
    webTracks: async () => web, observedUrl: async () => observed,
  });
}

test('prefer original across player lists, support CC and opaque translation URLs, no ASR if available', async () => {
  for (const choices of [[[translated, native]], [[translated], [native]], [[cc], [], [native]]]) {
    assert.equal((await read(...choices)).language, 'ai-zh');
  }
  assert.equal((await read([translated, cc])).source, 'bilibili-cc');
  const result = await read([translated]);
  assert.equal(result.source, 'bilibili-translation');
  assert.equal(result.language, 'ai-en');
  assert.equal(result.subtitles[0].text, ' test ');
  assert.equal((await read([], [], [translated])).language, 'ai-en');
  assert.equal((await read([], [], [], native.subtitle_url)).source, 'bilibili-player');
  await assert.rejects(read([], [], [], translated.subtitle_url), { code: 'UNSUPPORTED_URL' });
  await assert.rejects(read([], [], [], endpoint + '123457' + hash), { code: 'MISMATCH' });
  await assert.rejects(read(null), { code: 'NO_SUBTITLES' });
  await assert.rejects(read([{ ...translated, is_lock: true }]), { code: 'LOCKED' });
});

test('a failed final track lookup is not a confirmed empty list', async () => {
  const empty = async () => ({ json: { code: 0, data: { subtitle: { subtitles: [] } } } });
  await assert.rejects(fetchSubtitles(context, empty, {
    webTracks: async () => { throw new Error('offline'); },
  }), /offline/);
});

test('decode web player protobuf tracks, exact empty envelope and invalid responses', () => {
  const field = (id, bytes) => [id * 8 + 2, bytes.length, ...bytes];
  const item = [
    ...field(3, Buffer.from('ai-en')), ...field(4, Buffer.from('英文')),
    ...field(5, Buffer.from(translated.subtitle_url)), 56, 1, 72, 1,
  ];
  const encoded = Uint8Array.from(field(1, field(3, item)));
  const [track] = decodeTracks(encoded);
  assert.equal(track.subtitle_url, translated.subtitle_url);
  assert.equal(track.lan_doc, '英文');
  assert.equal(track.ai_type, 1);
  assert.deepEqual(decodeTracks(new Uint8Array([10, 0])), []);
  for (const broken of [[], [0], [8, 1], [10, 255], [10, 2, 26, 0], [10, 2, 8, 1],
    [10, 0, 16, 1], encoded.slice(0, -1)]) {
    assert.throws(() => decodeTracks(new Uint8Array(broken)), { code: 'INVALID_TRACKS' });
  }
});

test('player endpoint binds both ids and rejects login or malformed JSON', async t => {
  let response;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const params = new URL(url).searchParams;
    assert.equal(params.get('oid'), '456');
    assert.equal(params.get('pid'), '123');
    assert.equal(options.credentials, 'include');
    return Response.json(response);
  });
  response = { code: 0, data: { subtitles: [translated] } };
  assert.deepEqual(await webTracks(context), [translated]);
  response = { code: -101 };
  await assert.rejects(webTracks(context), { code: 'LOGIN_REQUIRED' });
  response = { code: 0, data: { unknown: true } };
  await assert.rejects(webTracks(context), { code: 'INVALID_TRACKS' });
});
