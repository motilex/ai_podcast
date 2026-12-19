import { partKey, transcriptRecord, withSummary } from './cache.js';
import { buildRequest } from './harness.js';

const asrStages = new Set(['downloading', 'loading_model', 'decoding', 'transcribing', 'completed']);
const terminal = new Set(['ready', 'absent', 'completed', 'failed', 'cancelled', 'cleared']);

// One instance in the extension's single offscreen document. Commands never wait
// for a whole task, so closing a panel or suspending the service worker is harmless.
export function createJobs({ cache, subtitles, transcribe, send, publish, notify }) {
  const jobs = new Map();
  let revision = Date.now() * 1000;

  function update(job, stage, detail = '', progress = null) {
    job.state = {
      key: job.key, revision: ++revision, stage, detail, progress,
      busy: !terminal.has(stage), requested: job.requested,
      hasTranscript: job.hasTranscript, hasSummary: job.hasSummary,
    };
    publish(job.state);
  }

  async function acquire(job, context) {
    const { signal } = job.controller;
    const { video } = context;
    // A player request can finish after the preview. Never cache a negative
    // result or carry one over to a different tab before starting ASR.
    update(job, 'subtitles');
    try {
      const data = await subtitles(context, signal);
      return transcriptRecord(video, {
        source: data.source, language: data.language, segments: data.subtitles,
      });
    } catch (error) {
      if (error?.code !== 'NO_SUBTITLES') throw error;
    }
    signal.throwIfAborted();
    if (!job.requested) return null;

    const { bvid, title, duration, url, part: { cid } } = video;
    update(job, 'starting_asr');
    const result = await transcribe({ bvid, cid, title, duration, url }, {
      signal,
      onProgress({ stage, progress, message }) {
        if (signal.aborted || !asrStages.has(stage) || jobs.get(job.key) !== job ||
            !['starting_asr', 'downloading', 'loading_model', 'decoding', 'transcribing'].includes(job.state.stage)) return;
        const fraction = Number.isFinite(progress) && progress >= 0 && progress <= 1 ? progress : null;
        update(job, stage === 'completed' ? 'transcribed' : stage,
          typeof message === 'string' ? message : '', fraction);
      },
    });
    signal.throwIfAborted();
    return transcriptRecord(video, result);
  }

  async function run(job, context, action) {
    const { video } = context;
    const { signal } = job.controller;
    try {
      if (action === 'clear') {
        update(job, 'clearing');
        await cache.remove(video);
        job.hasTranscript = job.hasSummary = false;
        update(job, 'cleared');
        return;
      }
      update(job, 'checking');
      let record = await cache.read(video);
      signal.throwIfAborted();
      job.hasTranscript = !!record;
      job.hasSummary = !!record?.summary;
      if (job.hasSummary) {
        update(job, 'completed', '已读取本地总结缓存');
        return;
      }
      if (!record) {
        record = await acquire(job, context);
        signal.throwIfAborted();
        if (!record) {
          update(job, 'absent');
          return;
        }
        update(job, 'saving_transcript');
        await cache.write(record);
        job.hasTranscript = true;
        signal.throwIfAborted();
      }
      if (!job.requested) {
        update(job, 'ready');
        return;
      }

      update(job, 'summarizing');
      const request = buildRequest({ ...video, subtitles: record.segments });
      job.sent = true;
      const reply = await send(request, signal);
      signal.throwIfAborted();
      const completed = withSummary(record, reply);
      update(job, 'saving_summary');
      await cache.write(completed);
      job.hasSummary = true;
      update(job, 'completed');
      notify(video);
    } catch (error) {
      if (signal.aborted || error?.name === 'AbortError') {
        update(job, 'cancelled', job.sent ? '已断开本机连接，已发出的请求仍可能产生费用。' : '');
      } else {
        update(job, 'failed', error?.message || '处理失败，请重试。');
      }
    }
  }

  function command(action, context) {
    const key = partKey(context.video);
    const existing = jobs.get(key);
    if (existing?.state.busy) {
      const { stage } = existing.state;
      if (action === 'cancel' && !['clearing', 'saving_summary', 'cancelling'].includes(stage)) {
        update(existing, 'cancelling');
        existing.controller.abort();
      } else if (action === 'summarize' && !existing.requested && stage !== 'clearing') {
        // The user can request a summary while the original subtitle preview is still loading.
        existing.requested = true;
        update(existing, stage, existing.state.detail, existing.state.progress);
      }
      return existing.state;
    }
    if (action === 'cancel') return existing?.state;
    if (action === 'inspect' && existing) return existing.state;
    const job = {
      key, controller: new AbortController(), requested: action === 'summarize',
      hasTranscript: existing?.hasTranscript ?? false, hasSummary: existing?.hasSummary ?? false,
    };
    jobs.set(key, job);
    void run(job, context, action);
    return job.state;
  }

  return { command, idle: () => !Array.from(jobs.values()).some(job => job.state.busy) };
}
