// Node only serves local files, starts a temporary Chrome profile and saves output.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { cpus, totalmem, tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const out = resolve(process.argv[2] ?? join(root, 'latest-run'));
const chrome = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const audio = 'BV1S9UBz8EFj-10m-15m.m4a';
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.wasm': 'application/wasm', '.m4a': 'audio/mp4', '.onnx': 'application/octet-stream' };
const done = Promise.withResolvers();
const server = createServer(async (req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:");
  if (req.url === '/result' && req.method === 'POST' && req.headers.origin === origin) {
    let body = '';
    for await (const part of req.setEncoding('utf8')) body += part;
    res.writeHead(204).end();
    done.resolve(body);
    return;
  }
  if (req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<script type="module" src="/browser.js"></script>');
    return;
  }
  const path = req.url === '/sample.m4a' ? '/' + audio : req.url;
  const file = join(root, path);
  const mime = types[extname(file)];
  const allowed = path === '/' + audio || path === '/browser.js' || path.startsWith('/assets/');
  if (!allowed || !mime || path.includes('..')) return res.writeHead(404).end();
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': mime, 'Content-Length': stat.size });
  createReadStream(file).pipe(res);
});

const timestamp = seconds => new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = await mkdtemp(join(tmpdir(), 'whisper-poc-'));
const child = spawn(chrome, ['--headless', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-sync', '--mute-audio', '--user-data-dir=' + profile, origin],
  { stdio: ['ignore', 'ignore', 'inherit'] });
child.on('error', done.reject);
const closed = new Promise(resolve => child.once('close', code => {
  done.reject(Error('Chrome exited before returning the result (' + code + ')'));
  resolve();
}));
const timeout = setTimeout(() => done.reject(Error('Timed out waiting for Chrome')), 600000);
try {
  const result = JSON.parse(await done.promise);
  if (result.error) throw Error(result.error);
  const { windows, audioSeconds, recognitionMs, model } = result;
  const weights = ['encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx'];
  Object.assign(result, {
    audio, videoStartSeconds: 600, cpu: cpus()[0].model, ramBytes: totalmem(),
    macOS: execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
    weightsBytes: weights.reduce((n, f) => n + statSync(join(root, 'assets', model, 'onnx', f)).size, 0),
    speedVsRealtime: audioSeconds * 1000 / recognitionMs,
    estimated76minRecognitionSeconds: recognitionMs / 1000 * 4560 / audioSeconds,
  });
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  const lines = windows.flatMap(({ start, end, chunks }) => {
    if (!chunks.some(c => c.text.trim())) throw Error('Missing ASR output at ' + start + 's');
    return chunks.filter(c => c.text.trim()).map(({ timestamp: [left, right], text }) => {
      const from = start + (left ?? 0);
      const to = right == null ? end : Math.min(start + right, end);
      return '[' + timestamp(from) + ' - ' + timestamp(to) + '] ' + text.trim();
    });
  });
  await writeFile(join(out, 'transcript.txt'), lines.join('\n') + '\n');
  console.log({ ...result, windows: windows.length, segments: lines.length, out });
} finally {
  clearTimeout(timeout);
  server.close();
  child.kill();
  await closed;
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
