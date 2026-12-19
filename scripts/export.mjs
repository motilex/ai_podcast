import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { extractVideo } from '../extension/lib/bilibili.js';
import { exportFile, SubtitleError } from '../extension/lib/subtitles.js';

const [, , href, output = 'exports'] = process.argv;
if (!href) {
  console.error('用法：node scripts/export.mjs "https://www.bilibili.com/video/BV…/?p=2" [输出目录]');
  process.exit(2);
}

try {
  const start = performance.now();
  const video = await extractVideo(href);
  const fetched = performance.now();
  const directory = resolve(output);
  await mkdir(directory, { recursive: true });
  for (const format of ['json', 'txt']) {
    const file = exportFile(video, format);
    const path = join(directory, file.name);
    await writeFile(path, file.text, { flag: 'wx' });
    console.log(path);
  }
  const elapsed = performance.now() - start;
  console.log(`${video.title} · P${video.part.page}/${video.part.total} · ${video.duration} 秒`);
  console.log(`${video.language} · ${video.subtitles.length} 条 · 获取 ${Math.round(fetched - start)} ms · 含写入 ${Math.round(elapsed)} ms`);
} catch (error) {
  if (error instanceof SubtitleError) console.error(error.code, error.message);
  else if (error.code === 'EEXIST') console.error('输出文件已存在，请指定另一个输出目录。');
  else console.error('导出失败，请检查输出目录及写入权限。', error.code ?? '');
  process.exitCode = 1;
}
