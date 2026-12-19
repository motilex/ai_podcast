import { assertCurrent, extractTab } from './tab.js';
import { exportFile, SubtitleError, timestamp } from './lib/subtitles.js';

const element = id => document.getElementById(id);
const status = element('status');
let tab;
let video;

function showVideo(info) {
  const { page, total, title } = info.part;
  element('title').textContent = info.title;
  element('meta').textContent = `${info.bvid} · P${page}/${total} · ${timestamp(info.duration).split('.')[0]}`;
  element('part').textContent = total > 1 ? title : '';
  element('video').hidden = false;
  status.textContent = '正在读取当前分 P 的 AI 字幕…';
}

function showError(error) {
  video = null;
  element('json').disabled = element('txt').disabled = true;
  element('preview').hidden = true;
  status.className = 'error';
  status.textContent = error instanceof SubtitleError ? error.message : '操作失败，请刷新视频页后重试。';
}

async function load() {
  const start = performance.now();
  video = null;
  element('retry').disabled = element('json').disabled = element('txt').disabled = true;
  element('video').hidden = element('preview').hidden = true;
  status.className = '';
  status.textContent = '正在识别当前视频…';
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && !tab.url) {
      throw new SubtitleError('TAB_ACCESS', '暂时无法读取网址。请在 B 站视频页加载完成后重新打开扩展。');
    }
    video = await extractTab(tab, showVideo);
    const seconds = ((performance.now() - start) / 1000).toFixed(2);
    status.textContent = `${video.subtitles.length} 条字幕 · ${video.language} · 耗时 ${seconds} 秒`;
    const first = video.subtitles[0];
    const preview = element('preview');
    preview.querySelector('time').textContent = `${timestamp(first.start)} – ${timestamp(first.end)}`;
    preview.querySelector('div').textContent = first.text;
    preview.hidden = false;
    element('json').disabled = element('txt').disabled = false;
  } catch (error) {
    showError(error);
  } finally {
    element('retry').disabled = false;
  }
}

async function download(format) {
  const snapshot = video;
  if (!snapshot) return;
  try {
    await assertCurrent(tab);
    if (snapshot !== video) return;
    const file = exportFile(snapshot, format);
    const link = document.createElement('a');
    link.download = file.name;
    link.href = URL.createObjectURL(new Blob([file.text], { type: file.type + ';charset=utf-8' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch (error) {
    showError(error);
  }
}

element('retry').addEventListener('click', load);
element('json').addEventListener('click', () => download('json'));
element('txt').addEventListener('click', () => download('txt'));
load();
