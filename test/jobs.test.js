import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { createJobs } from '../extension/lib/jobs.js';
import { partKey, transcriptRecord, validRecord, withSummary } from '../extension/lib/cache.js';
import { SubtitleError } from '../extension/lib/subtitles.js';

const video = {
  bvid: 'BV1S9UBz8EFj', title: '测试', duration: 30, url: 'https://www.bilibili.com/video/BV1S9UBz8EFj/',
  part: { page: 1, total: 2, cid: 100, title: 'P1' },
};
const context = { video, aid: 123, tabId: 77 };
const second = { ...video, part: { ...video.part, cid: 101, page: 2 } };
const segments = [{ id: 1, start: 0.125, end: 3, text: '  文字稿\n' }];
const asr = { source: 'whisper', language: 'en', segments };
const success = {
  success: true, core_idea: '观点', session_id: 'session-one',
  sections: [{ title: '标题', content: '内容', references: [{ segment_id: 1, description: '证据' }] }],
};
const empty = async () => { throw new SubtitleError('NO_SUBTITLES', '没有字幕'); };

function setup(overrides = {}) {
  const data = new Map();
  const events = [];
  const notifications = [];
  const cache = {
    async read(info) { return validRecord(info, data.get(partKey(info))); },
    async write(record) { data.set(record.key, record); },
    async remove(info) { data.delete(partKey(info)); },
  };
  const jobs = createJobs({
    cache, publish: state => events.push(state), notify: info => notifications.push(info),
    subtitles: async () => ({ source: 'bilibili', language: 'ai-zh', subtitles: segments }),
    transcribe: async () => asr, send: async () => success, ...overrides,
  });
  const command = (action, info = context) => jobs.command(action, info);
  return { data, cache, events, notifications, command, jobs };
}

test('overlapping windows and clicks share one job, cache hit does not start Harness again', async () => {
  const waiting = Promise.withResolvers();
  let reads = 0, sends = 0;
  const { command, data, notifications } = setup({
    subtitles: async () => { reads++; return waiting.promise; },
    send: async request => {
      sends++;
      assert.deepEqual(request, {
        action: 'summarize', video: { bvid: video.bvid, title: video.title, duration: 30 }, segments,
      });
      return success;
    },
  });
  command('inspect');
  await tick();
  const active = command('summarize');
  assert.equal(active.stage, 'subtitles');
  assert.deepEqual(command('summarize', { ...context, tabId: 99 }), active);
  assert.equal(command('clear').busy, true);
  waiting.resolve({ source: 'bilibili-translation', language: 'ai-en', subtitles: segments });
  await tick();
  assert.equal(command('inspect').stage, 'completed');
  const saved = data.get(partKey(video));
  assert.equal(saved.source, 'bilibili-translation');
  assert.equal(saved.summary.session_id, success.session_id);
  assert.ok(saved.createdAt && saved.version);
  command('summarize');
  await tick();
  assert.equal(command('inspect').hasSummary, true);
  assert.deepEqual([reads, sends, notifications.length], [1, 1, 1]);
});

test('a preview never starts ASR; ASR progress is reported honestly and stored before host failure', async () => {
  let calls = 0, sends = 0;
  const { command, data, events, notifications } = setup({
    subtitles: empty,
    transcribe: async (input, { onProgress, signal }) => {
      calls++;
      assert.deepEqual(input, { bvid: video.bvid, cid: 100, title: video.title, duration: 30, url: video.url });
      assert.ok(signal instanceof AbortSignal);
      for (const progress of [null, 0, 0.45, 2]) onProgress({ stage: 'transcribing', progress });
      onProgress({ stage: 'completed', progress: 1 });
      return { ...asr, audio: 'not-for-storage' };
    },
    send: async () => {
      assert.deepEqual(data.get(partKey(video)).segments, segments);
      return ++sends === 1 ? { success: false, error: '模拟失败' } : success;
    },
  });
  command('inspect');
  await tick();
  assert.equal(command('inspect').stage, 'absent');
  assert.equal(calls, 0);
  command('summarize');
  await tick();
  assert.deepEqual(events.filter(s => s.stage === 'transcribing').map(s => s.progress), [null, 0, 0.45, null]);
  assert.equal(command('inspect').stage, 'failed');
  assert.equal(command('inspect').detail, '模拟失败');
  assert.ok(!JSON.stringify(data.get(partKey(video))).includes('not-for-storage'));
  command('summarize');
  await tick();
  assert.equal(command('inspect').stage, 'completed');
  assert.deepEqual([calls, sends, notifications.length], [1, 2, 1]);
});

test('after an empty preview a late player track takes priority over ASR', async () => {
  let checks = 0, asrCalls = 0;
  const { command, data } = setup({
    subtitles: async () => ++checks === 1 ? empty() :
      { source: 'bilibili-player', language: 'und', subtitles: segments },
    transcribe: async () => { asrCalls++; return asr; },
  });
  command('inspect');
  await tick();
  assert.equal(command('inspect').stage, 'absent');
  command('summarize');
  await tick();
  assert.equal(command('inspect').stage, 'completed');
  assert.equal(data.get(partKey(video)).source, 'bilibili-player');
  assert.deepEqual([checks, asrCalls], [2, 0]);
});

test('network, permissions, parsing or missing URLs cannot trigger a transcription or charge', async () => {
  for (const code of ['NETWORK', 'LOGIN_REQUIRED', 'RATE_LIMIT', 'INVALID_TRACKS', 'LOCKED', 'NO_URL', 'EMPTY_BODY']) {
    const { command, events } = setup({
      subtitles: async () => { throw new SubtitleError(code, code); },
    });
    command('summarize');
    await tick();
    assert.equal(command('inspect').detail, code);
    assert.deepEqual(events.map(x => x.stage), ['checking', 'subtitles', 'failed']);
  }
});

test('abort stops ASR or an active native request, ignores late replies and keeps completed transcripts', async () => {
  for (const duringASR of [true, false]) {
    const waiting = Promise.withResolvers();
    let signal;
    const { command, data, jobs, notifications } = setup({
      subtitles: empty,
      transcribe: async (_, options) => { signal = options.signal; return duringASR ? waiting.promise : asr; },
      send: async (_, inputSignal) => { signal = inputSignal; return waiting.promise; },
    });
    command('summarize');
    await tick();
    assert.equal(jobs.idle(), false);
    command('cancel');
    assert.equal(signal.aborted, true);
    waiting.resolve(duringASR ? asr : success);
    await tick();
    assert.equal(command('inspect').stage, 'cancelled');
    assert.equal(jobs.idle(), true);
    assert.equal(data.size, duringASR ? 0 : 1);
    assert.equal(data.get(partKey(video))?.summary, undefined);
    assert.equal(notifications.length, 0);
  }
});

test('cache selection checks version, CID, duration, transcript and summary, clear targets only one CID', async () => {
  const saved = withSummary(transcriptRecord(video, asr), success);
  for (const patch of [{ version: -1 }, { segments: [] }, { segments: [{ ...segments[0], id: 4 }] }]) {
    assert.equal(validRecord(video, { ...saved, ...patch }), null);
  }
  assert.equal(validRecord(second, saved), null);
  assert.equal(validRecord({ ...video, duration: 31 }, saved), null);
  const damaged = validRecord(video, { ...saved, summary: { success: true } });
  assert.ok(!damaged.summary);
  assert.deepEqual(damaged.segments, segments);
  const { command, data } = setup();
  data.set(partKey(video), saved);
  data.set(partKey(second), transcriptRecord(second, asr));
  command('clear');
  await tick();
  assert.deepEqual([...data.keys()], [partKey(second)]);
  assert.equal(command('inspect').stage, 'cleared');
});

test('a failed transcript commit stops before any paid request', async () => {
  const { command, cache, events } = setup();
  cache.write = async () => { throw new Error('quota'); };
  command('summarize');
  await tick();
  assert.equal(command('inspect').stage, 'failed');
  assert.equal(command('inspect').detail, 'quota');
  assert.equal(events.some(e => e.stage === 'summarizing'), false);
});
