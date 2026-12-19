// Avoid merging overlapping ASR text. Split at a quiet 100 ms interval near each window's end.
const rate = 16000;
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
  if (text && !sparse) return { chunks, fallback: false };

  // Decode shorter pieces without timestamp prediction. Their exact input bounds
  // supply the timestamps; keep the previous output for inspection.
  const cut = quietCut(input, Math.floor(input.length * 0.35), Math.floor(input.length * 0.65));
  const retry = [];
  for (const [left, right] of [[0, cut], [cut, input.length]]) {
    const { text } = await recognize(input.subarray(left, right), { ...settings, return_timestamps: false });
    retry.push({ timestamp: [left / rate, right / rate], text });
  }
  return { chunks: retry, fallback: true, initialChunks: chunks };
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
  // Keep the speech settings from the short sample, including initial <|nocaptions|> suppression.
  const settings = { return_timestamps: true, begin_suppress_tokens: [220, 50256, 50361] };
  const { fullVersionList } = await navigator.userAgentData.getHighEntropyValues(['fullVersionList']);
  const files = await (await fetch('/audio-list')).json();
  const loadStart = performance.now();
  const recognize = await pipeline('automatic-speech-recognition', model, options);
  const modelLoadMs = performance.now() - loadStart;
  const windows = [];
  let readDecodeMs = 0, recognitionMs = 0, consumed = 0;
  let tail = new Float32Array();
  for (const [i, file] of files.entries()) {
    const readStart = performance.now();
    const decoded = await read_audio(file, rate);
    // Keep the unprocessed tail for the next part so file boundaries never cut an ASR window.
    const pcm = new Float32Array(tail.length + decoded.length);
    pcm.set(tail);
    pcm.set(decoded, tail.length);
    const asrStart = performance.now();
    readDecodeMs += asrStart - readStart;
    let start = 0;
    while (start < pcm.length && (i === files.length - 1 || pcm.length - start > 21 * rate)) {
      const end = pcm.length - start <= 21 * rate
        ? pcm.length : quietCut(pcm, start + 14 * rate, start + 18 * rate);
      const input = pcm.subarray(start, end);
      const result = await recognizeWindow(recognize, input, settings);
      windows.push({ start: (consumed + start) / rate, end: (consumed + end) / rate, ...result });
      start = end;
    }
    consumed += start;
    tail = pcm.slice(start);
    recognitionMs += performance.now() - asrStart;
    await fetch('/progress', { method: 'POST', body: JSON.stringify({
      part: i + 1, seconds: consumed / rate, windows: windows.length, recognitionMs,
    }) });
  }

  return {
    model, ...options, settings, transformersJS: env.version,
    onnxRuntime: env.backends.onnx.versions, threads: wasm.numThreads,
    browser: fullVersionList.find(v => v.brand === 'Google Chrome') ?? navigator.userAgent,
    audioSeconds: consumed / rate, sampleRate: rate,
    readDecodeMs, modelLoadMs, recognitionMs, windows,
  };
}

const result = await transcribe().catch(e => ({ error: String(e.stack || e) }));
await fetch('/result', { method: 'POST', body: JSON.stringify(result) });
