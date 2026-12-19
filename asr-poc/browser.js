// Avoid merging overlapping ASR text. Split at a quiet 100 ms interval near each window's end.
const rate = 16000;
function nextCut(pcm, start) {
  if (pcm.length - start <= 21 * rate) return pcm.length;
  let cut, minEnergy = Infinity;
  for (let i = start + 14 * rate; i < start + 18 * rate; i += 1600) {
    let energy = 0;
    for (let j = i; j < i + 1600; ++j) energy += pcm[j] ** 2;
    if (energy < minEnergy) {
      minEnergy = energy;
      cut = i + 800;
    }
  }
  return cut;
}

// Loaded as an ES module in Chrome. All model files and WASM come from localhost.
async function transcribe() {
  const { env, pipeline, read_audio } = await import('./assets/transformers.min.js');
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.useBrowserCache = false;
  env.localModelPath = '/assets/';
  const wasm = env.backends.onnx.wasm;
  wasm.wasmPaths = location.origin + '/assets/';
  if (!crossOriginIsolated) throw Error('WASM threads require cross-origin isolation');
  wasm.numThreads = 4;

  const model = 'Xenova/whisper-base.en';
  const options = { device: 'wasm', dtype: 'q8' };
  // Every window in this interview has speech. Exclude the English <|nocaptions|> token at startup.
  const settings = { return_timestamps: true, begin_suppress_tokens: [220, 50256, 50361] };
  const { fullVersionList } = await navigator.userAgentData.getHighEntropyValues(['fullVersionList']);
  const t0 = performance.now();
  const pcm = await read_audio('/sample.m4a', rate);
  const t1 = performance.now();
  const recognize = await pipeline('automatic-speech-recognition', model, options);
  const t2 = performance.now();
  const windows = [];
  for (let start = 0; start < pcm.length;) {
    const end = nextCut(pcm, start);
    const input = pcm.subarray(start, end);
    let { chunks } = await recognize(input, settings);
    const fallback = !chunks.some(chunk => chunk.text.trim());
    if (fallback) {
      const { text } = await recognize(input, { ...settings, return_timestamps: false });
      chunks = [{ timestamp: [0, input.length / rate], text }];
    }
    windows.push({ start: start / rate, end: end / rate, fallback, chunks });
    start = end;
  }
  const t3 = performance.now();

  return {
    model, ...options, settings, transformersJS: env.version,
    onnxRuntime: env.backends.onnx.versions, threads: wasm.numThreads,
    browser: fullVersionList.find(v => v.brand === 'Google Chrome') ?? navigator.userAgent,
    audioSeconds: pcm.length / rate, sampleRate: rate,
    readDecodeMs: t1 - t0, modelLoadMs: t2 - t1, recognitionMs: t3 - t2, windows,
  };
}

const result = await transcribe().catch(e => ({ error: String(e.stack || e) }));
await fetch('/result', { method: 'POST', body: JSON.stringify(result) });
