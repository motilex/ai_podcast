// One public Bilibili interview. Never request video streams, cookies or subtitles.
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { api } from '../extension/lib/transport.js';

const bvid = 'BV1S9UBz8EFj';
const url = 'https://www.bilibili.com/video/' + bvid + '/';
const agent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

function request(href, output) {
  // Avoid logging the signed URL, including when the CDN rejects a request.
  const { status, stdout } = spawnSync('curl', [
    '-q', '-fsSL', '--proto', '=https', '--connect-timeout', '10', '--max-time', output ? '300' : '20',
    '-A', agent, '-e', url, ...(output ? ['-o', output] : []), href,
  ], { encoding: 'utf8' });
  if (status !== 0) throw Error((output ? 'Audio download' : 'Bilibili metadata') + ' failed (curl ' + status + ')');
  if (!output) return { json: JSON.parse(stdout) };
}

export async function prepareFullAudio(dir) {
  const t0 = performance.now();
  const view = await api(request, 'web-interface/view', { bvid }, '获取视频信息');
  const part = view.pages?.find(p => p.page === 1);
  if (view.bvid !== bvid || !part?.cid || !part.duration || view.state !== 0 || view.redirect_url) {
    throw Error('Unexpected video or part');
  }
  const play = await api(request, 'player/playurl', { bvid, cid: part.cid, fnval: 16, fnver: 0, fourk: 0 }, '读取独立音轨');
  const stream = play.dash?.audio?.filter(a => a.codecs?.startsWith('mp4a.'))
    .sort((a, b) => b.bandwidth - a.bandwidth)[0];
  if (!stream || Math.abs(play.timelength / 1000 - part.duration) > 2) {
    throw Error('No full length DASH AAC audio');
  }
  const audio = join(dir, 'audio.m4s');
  const t1 = performance.now();
  const cdn = new URL(stream.baseUrl ?? stream.base_url);
  if (cdn.protocol !== 'https:' || !cdn.hostname.endsWith('.bilivideo.com')) throw Error('Unexpected audio CDN');
  request(cdn.href, audio);
  const t2 = performance.now();
  const { streams, format } = JSON.parse(execFileSync('ffprobe', ['-v', 'error',
    '-show_entries', 'stream=codec_name,codec_type,sample_rate,channels:format=duration', '-of', 'json', audio]));
  const duration = Number(format.duration);
  if (streams.length !== 1 || streams[0].codec_type !== 'audio' || streams[0].codec_name !== 'aac' ||
      !Number.isFinite(duration) || Math.abs(duration - part.duration) > 2) {
    throw Error('Expected one complete audio stream, got ' + JSON.stringify({ streams, duration }));
  }
  // Repackage AAC without transcoding. Chrome only has to decode five minutes at a time.
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-i', audio, '-map', '0:a:0', '-c:a', 'copy',
    '-f', 'segment', '-segment_time', '300', '-reset_timestamps', '1', join(dir, 'part-%04d.m4a')]);
  const files = readdirSync(dir).filter(f => f.endsWith('.m4a')).sort().map(f => join(dir, f));
  if (!files.length) throw Error('No audio parts');
  const source = {
    bvid, url, cid: part.cid, title: view.title, videoSeconds: part.duration,
    streamId: stream.id, ...streams[0], streamSeconds: duration, audioBytes: statSync(audio).size,
    lookupMs: t1 - t0, downloadMs: t2 - t1, probeAndSplitMs: performance.now() - t2, parts: files.length,
  };
  console.log(source);
  return { source, files };
}
