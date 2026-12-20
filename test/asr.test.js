import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { transcribeVideo } from '../extension/asr/index.js';

const video = { bvid: 'BV1S9UBz8EFj', cid: 13 };
const sample = Uint8Array.of(0, 0, 0, 8, 102, 116, 121, 112);

// Exercise the real audio reader, job cancellation and worker lifecycle without
// network access or model files. The test owns all workers until the idle timer.
function setup(t) {
  const workers = [];
  const state = { workers, loads: 0, decodes: 0 };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = new Map();
  function install(key, value) {
    original.set(key, globalThis[key]);
    globalThis[key] = value;
  }
  t.after(() => {
    t.mock.timers.tick(60_000);
    for (const [key, value] of original) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    assert.ok(workers.every(worker => worker.terminated));
  });
  install('document', {});
  install('OfflineAudioContext', class {
    async decodeAudioData() {
      state.decodes++;
      return { numberOfChannels: 1, getChannelData: () => new Float32Array(16000) };
    }
  });
  install('Worker', class {
    constructor() { workers.push(this); }
    postMessage(data) {
      if (data.load) {
        state.loads++;
        if (state.blockLoad) return;
        this.reply({ ready: true });
      } else {
        assert.equal(data.samples[0].length, 16000);
        if (state.blockInference) return;
        this.reply({ segments: [{ id: 1, start: 0, end: 1, text: 'hello' }] });
      }
    }
    reply(data) { this.onmessage?.({ data }); }
    terminate() { this.terminated = true; }
  });
  install('fetch', async (url, { signal }) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/view')) return Response.json({ code: 0, data: {
      bvid: video.bvid, state: 0, pages: [{ cid: video.cid, duration: 1 }], rights: { pay: state.paid },
    } });
    if (path.endsWith('/playurl')) return Response.json({ code: 0, data: {
      timelength: 1000, dash: { audio: [{ codecs: 'mp4a.40.2', baseUrl: 'https://test.bilivideo.com/audio' }] },
    } });
    state.signal = signal;
    return state.response ?? new Response(sample);
  });
  return state;
}

test('decode and model loading overlap, inference waits for both, progress stays ordered', async t => {
  const state = setup(t);
  state.blockLoad = true;
  const events = [];
  const result = transcribeVideo(video, { onProgress: p => events.push(p) });
  await tick();
  assert.equal(state.decodes, 1);
  const [worker] = state.workers;
  worker.reply({ stage: 'loading_model', progress: 0.45 });
  assert.equal(events.at(-1).progress, 0.45);
  worker.reply({ ready: true });
  assert.equal((await result).segments[0].text, 'hello');
  assert.deepEqual(events.filter(p => p.progress === 1).map(p => p.stage),
    ['downloading', 'decoding', 'loading_model', 'completed']);
});

test('reuse a completed model only while idle, expire it and isolate concurrent jobs', async t => {
  const state = setup(t);
  await transcribeVideo(video);
  await transcribeVideo(video);
  assert.equal(state.loads, 1);
  assert.equal(state.decodes, 2);
  t.mock.timers.tick(60_000);
  assert.ok(state.workers[0].terminated);
  state.blockInference = true;
  const c = new AbortController();
  const cancelled = transcribeVideo(video, { signal: c.signal });
  await tick();
  state.blockInference = false;
  const other = await transcribeVideo(video);
  assert.equal(other.language, 'en');
  c.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(state.loads, 3);
  assert.ok(state.workers[1].terminated);
  assert.ok(!state.workers[2].terminated);
});

test('access and HTTP failures never start Whisper, an incomplete body discards the loader', async t => {
  const state = setup(t);
  state.paid = true;
  await assert.rejects(transcribeVideo(video), /公开普通视频/);
  state.paid = false;
  state.response = new Response(null, { status: 403 });
  await assert.rejects(transcribeVideo(video), /403/);
  assert.equal(state.loads, 0);
  state.blockLoad = true;
  state.response = new Response(sample, { headers: { 'Content-Length': '20' } });
  await assert.rejects(transcribeVideo(video), /下载不完整/);
  assert.ok(state.workers[0].terminated);
  assert.equal(state.decodes, 0);
});

test('abort or model failure stops the sibling download and discards the failed worker', async t => {
  const state = setup(t);
  state.blockLoad = true;
  for (const cancel of [true, false]) {
    const c = new AbortController();
    let stream;
    state.response = new Response(new ReadableStream({ start(s) { stream = s; } }));
    const result = transcribeVideo(video, { signal: c.signal });
    await tick();
    const worker = state.workers.at(-1);
    if (cancel) c.abort();
    else worker.reply({ error: 'model failed' });
    await assert.rejects(result, cancel ? { name: 'AbortError' } : /model failed/);
    assert.ok(state.signal.aborted && worker.terminated);
    stream.close();
    await tick();
  }
  assert.equal(state.loads, 2);
  assert.equal(state.decodes, 0);
});
