// Avoid merging overlapping ASR text. Split at a quiet 100 ms interval near each window's end.
import { RATE as rate } from './decode.js';
import { toSegments } from './segments.js';

function quietCut(pcm, from, until) {
  let cut, minEnergy = Infinity;
  for (let i = from; i < until; i += 1600) {
    let energy = 0;
    for (let j = i; j < i + 1600; ++j) energy += pcm[j] ** 2;
    if (energy < minEnergy) {
      minEnergy = energy;
      cut = i + 800;
    }
  }
  return cut;
}

async function recognizeWindow(recognize, input, settings) {
  const { chunks } = await recognize(input, settings);
  const seconds = input.length / rate;
  const text = chunks.map(c => c.text).join(' ').trim();
  const lastEnd = chunks.at(-1)?.timestamp[1] ?? seconds;
  // Speaker changes can truncate an otherwise non-empty result. Limit this check to
  // speech-length windows so a short music outro need not be turned into dialogue.
  const sparse = seconds > 10 && (seconds - lastEnd > 5 || text.split(/\s+/).length < seconds);
  if (text && !sparse) return chunks;

  // Decode shorter pieces without timestamp prediction. Their exact input bounds
  // supply the timestamps.
  if (seconds < 1) return chunks;
  const cut = quietCut(input, Math.floor(input.length * 0.35), Math.floor(input.length * 0.65));
  const retry = [];
  for (const [left, right] of [[0, cut], [cut, input.length]]) {
    const { text } = await recognize(input.subarray(left, right), { ...settings, return_timestamps: false });
    retry.push({ timestamp: [left / rate, right / rate], text });
  }
  return retry;
}

const report = (stage, progress, message) => postMessage({ stage, progress, message });

async function load() {
  const { pipeline, env } = await import('./vendor/transformers.min.js');
  env.allowLocalModels = false;
  env.useBrowserCache = typeof caches !== 'undefined';
  const wasm = env.backends.onnx.wasm;
  wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
  wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  wasm.proxy = false;

  // The cache is keyed by the resolved URL including the pinned model revision.
  const modelBytes = 79_041_253; // Seven Q8 model and tokenizer files at this revision.
  const loaded = new Map();
  let last = 0;
  return pipeline('automatic-speech-recognition', 'Xenova/whisper-base.en', {
    revision: '95bf40a508535962c6483ead40270b2e32267508',
    device: 'wasm', dtype: 'q8',
    progress_callback(event) {
      if (event.status !== 'progress' || !Number.isFinite(event.loaded)) return;
      loaded.set(event.file, event.loaded);
      const bytes = [...loaded.values()].reduce((total, n) => total + n, 0);
      const percent = Math.min(99, Math.floor(100 * bytes / modelBytes));
      if (percent <= last) return;
      last = percent;
      report('loading_model', percent / 100, '正在加载 Whisper 英文模型');
    },
  });
}

async function transcribe(recognize, samples) {
  const total = samples.reduce((n, part) => n + part.length, 0);
  const settings = { return_timestamps: true, begin_suppress_tokens: [220, 50256, 50361] };
  const windows = [];
  let consumed = 0;
  let tail = new Float32Array();
  report('transcribing', 0, '正在进行语音识别');
  for (let i = 0; i < samples.length; i++) {
    const pcm = new Float32Array(tail.length + samples[i].length);
    pcm.set(tail);
    pcm.set(samples[i], tail.length);
    samples[i] = null;
    let start = 0;
    while (start < pcm.length && (i === samples.length - 1 || pcm.length - start > 21 * rate)) {
      const end = pcm.length - start <= 21 * rate
        ? pcm.length : quietCut(pcm, start + 14 * rate, start + 18 * rate);
      const chunks = await recognizeWindow(recognize, pcm.subarray(start, end), settings);
      windows.push({ start: (consumed + start) / rate, end: (consumed + end) / rate, chunks });
      start = end;
      report('transcribing', (consumed + end) / total, '正在进行语音识别');
    }
    consumed += start;
    tail = pcm.slice(start);
  }
  return toSegments(windows, total / rate);
}

// The owner lends this worker to one job at a time. Only the model survives a
// successful request. All PCM, windows and timestamps are local to transcribe().
let recognize;
self.onmessage = async ({ data }) => {
  try {
    if (data.load) {
      recognize = await load();
      postMessage({ ready: true });
    } else {
      const segments = await transcribe(recognize, data.samples);
      postMessage({ segments });
    }
  } catch (error) {
    const reason = recognize ? '语音识别失败' : 'Whisper 模型加载失败，请检查扩展运行库、WASM 权限或模型下载网络';
    const detail = String(error.message ?? error).replace(/https?:\/\/\S+/g, '[URL]').slice(0, 200);
    postMessage({ error: reason + '。' + detail });
  }
};
