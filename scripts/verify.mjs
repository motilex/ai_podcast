// Compare previously exported files with fresh public metadata and the original CDN body.
// Requests use no browser profile. Nothing from the API is written to disk.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extractVideo } from '../extension/lib/bilibili.js';
import { fetchJson } from '../extension/lib/transport.js';

const paths = process.argv.slice(2);
if (!paths.length) {
  console.error('用法：node scripts/verify.mjs exports/视频-P1.json [更多 JSON 文件]');
  process.exit(2);
}

function referenceTime(seconds) {
  const ms = Math.round(seconds * 1000);
  const hours = String(Math.floor(ms / 3600000)).padStart(2, '0');
  return hours + new Date(ms % 3600000).toISOString().slice(13, 23);
}

for (const path of paths) {
  assert.match(path, /\.json$/i);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  const txt = await readFile(path.replace(/\.json$/i, '.txt'), 'utf8');
  let source;
  let metadata;
  const request = async url => {
    const reply = await fetchJson(url);
    if (new URL(url).hostname === 'aisubtitle.hdslb.com') source = reply.json?.body;
    if (new URL(url).pathname === '/x/web-interface/view') metadata = reply.json?.data;
    return reply;
  };
  const current = await extractVideo(saved.url, { request });
  const part = metadata.pages.find(p => p.page === saved.part.page);
  assert.equal(saved.title, metadata.title);
  assert.equal(saved.bvid, metadata.bvid);
  assert.equal(saved.duration, part.duration ?? metadata.duration);
  assert.equal(saved.part.cid, part.cid);
  assert.equal(saved.part.title, part.part);
  assert.equal(saved.part.total, metadata.pages.length);
  assert.equal(saved.url, current.url);
  assert.equal(saved.language, current.language);
  assert.equal(saved.subtitles.length, source.length);

  const lines = source.toSorted((a, b) => a.from - b.from).map(({ from, to, content }, i) => {
    assert.deepEqual(saved.subtitles[i], { id: i + 1, start: from, end: to, text: content });
    return `[${referenceTime(from)} - ${referenceTime(to)}] ${content}\n`;
  });
  assert.ok(lines.join('') === txt, 'TXT 与原始字幕不一致');
  assert.ok(!/subtitle_url|auth_key=|SESSDATA=|bili_jct=|Cookie:/i.test(JSON.stringify(saved) + txt),
    '文件中出现了可疑的临时链接或凭据字段，请检查');
  console.log(`${path} · ${source.length} 条 · 元数据、原文、时间戳与 TXT 核对通过`);
}
