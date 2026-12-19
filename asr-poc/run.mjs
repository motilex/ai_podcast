// Node obtains the audio and manages a local-only Chrome session. All ASR runs in Chrome.
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { cpus, totalmem, tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toText, toJson } from '../extension/lib/subtitles.js';
import { prepareFullAudio } from './audio.mjs';
import { toSegments } from './segments.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const full = process.argv[2] === '--full';
const out = resolve(process.argv[full ? 3 : 2] ?? join(root, full ? 'full-run' : 'latest-run'));
const chrome = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const audio = 'BV1S9UBz8EFj-10m-15m.m4a';
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.wasm': 'application/wasm', '.m4a': 'audio/mp4', '.onnx': 'application/octet-stream' };

function serve(files, done) {
  const audioPaths = new Map(files.map((file, i) => ['/audio/' + i + '.m4a', file]));
  const server = createServer(async (req, res) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:");
    if (req.url === '/audio-list') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify([...audioPaths.keys()]));
      return;
    }
    const origin = 'http://127.0.0.1:' + server.address().port;
    if (['/result', '/progress'].includes(req.url) && req.method === 'POST' && req.headers.origin === origin) {
      let body = '';
      for await (const part of req.setEncoding('utf8')) body += part;
      res.writeHead(204).end();
      if (req.url === '/result') done.resolve(body);
      else console.log('Progress', body);
      return;
    }
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<script type="module" src="/browser.js"></script>');
      return;
    }
    const path = req.url;
    const file = audioPaths.get(path) ?? join(root, path);
    const mime = types[extname(file)];
    const allowed = audioPaths.has(path) || path === '/browser.js' || path.startsWith('/assets/');
    if (!allowed || !mime || path.includes('..')) return res.writeHead(404).end();
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': stat.size });
    createReadStream(file).pipe(res);
  });
  return server;
}

// Sample the isolated Chrome process tree. Summed RSS can double-count shared pages.
function chromeRssBytes(pid) {
  const { status, stdout } = spawnSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' });
  if (status !== 0) return 0;
  const rows = stdout.trim().split('\n').map(row => row.trim().split(/\s+/).map(Number));
  const ids = new Set([pid]);
  for (const id of ids) {
    for (const [child, parent] of rows) if (parent === id) ids.add(child);
  }
  return rows.reduce((total, [id, , kb]) => total + (ids.has(id) ? kb * 1024 : 0), 0);
}

async function runBrowser(files, profile) {
  const done = Promise.withResolvers();
  const server = serve(files, done);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const child = spawn(chrome, ['--headless', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-sync', '--mute-audio', '--user-data-dir=' + profile, origin],
    { stdio: ['ignore', 'ignore', 'inherit'] });
  child.on('error', done.reject);
  const closed = new Promise(resolve => child.once('close', code => {
    done.reject(Error('Chrome exited before returning the result (' + code + ')'));
    resolve();
  }));
  const timeout = setTimeout(() => done.reject(Error('Timed out waiting for Chrome')), full ? 1800000 : 600000);
  let peakRss = 0;
  const sampler = setInterval(() => { peakRss = Math.max(peakRss, chromeRssBytes(child.pid)); }, 2000);
  try {
    const result = JSON.parse(await done.promise);
    if (result.error) throw Error(result.error);
    return { ...result, chromePeakSampledRssBytes: peakRss || null };
  } finally {
    clearInterval(sampler);
    clearTimeout(timeout);
    server.close();
    child.kill();
    await closed;
  }
}

const temp = await mkdtemp(join(tmpdir(), 'whisper-poc-'));
try {
  const started = performance.now();
  const { source, files } = full ? await prepareFullAudio(temp) : {
    source: { audio, audioBytes: statSync(join(root, audio)).size }, files: [join(root, audio)],
  };
  const { windows, ...result } = await runBrowser(files, join(temp, 'profile'));
  const { audioSeconds, recognitionMs, model } = result;
  const weights = ['encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx'];
  Object.assign(result, {
    ...source, videoStartSeconds: full ? 0 : 600, cpu: cpus()[0].model, ramBytes: totalmem(),
    macOS: execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
    weightsBytes: weights.reduce((n, f) => n + statSync(join(root, 'assets', model, 'onnx', f)).size, 0),
    speedVsRealtime: audioSeconds * 1000 / recognitionMs,
    windowCount: windows.length, fallbackCount: windows.filter(w => w.fallback).length,
  });
  if (!full) result.estimated76minRecognitionSeconds = recognitionMs / 1000 * 4560 / audioSeconds;
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'result.json'), toJson({ ...result, windows }));
  if (full && Math.abs(audioSeconds - source.streamSeconds) > 0.5) {
    throw Error('Decoded duration differs from stream: ' + audioSeconds + ' vs ' + source.streamSeconds);
  }
  const { segments, windowTimestamps, clippedEnds } = toSegments({ windows, audioSeconds });
  await writeFile(join(out, 'segments.json'), toJson({ segments }));
  await writeFile(join(out, 'transcript.txt'), toText({ subtitles: segments }));
  const metrics = {
    ...result, windowTimestamps, clippedEnds, segmentCount: segments.length, totalMs: performance.now() - started,
  };
  await writeFile(join(out, 'metrics.json'), toJson(metrics));
  console.log({ ...metrics, out });
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 3 });
}
