import { assertCurrent, extractTab, samePart, seekTab } from './tab.js';
import { exportFile, SubtitleError, timestamp } from './lib/subtitles.js';
import { summarize } from './lib/harness.js';

const element = id => document.getElementById(id);
const status = element('status');
const summaryStatus = element('summary-status');
const summarizeButton = element('summarize');
const preview = element('preview');
const { id: windowId } = await chrome.windows.getCurrent();
let current;

function message(error) {
  return error instanceof SubtitleError ? error.message : '操作失败，请刷新视频页后重试。';
}

function showVideo(info) {
  const { page, total, title } = info.part;
  element('title').textContent = info.title;
  element('meta').textContent = `${info.bvid} · P${page}/${total} · ${timestamp(info.duration).split('.')[0]}`;
  element('part').textContent = total > 1 ? title : '';
  element('video').hidden = false;
  status.textContent = '正在读取当前分 P 的 AI 字幕…';
}

function setWaiting(waiting) {
  summarizeButton.disabled = waiting || !current.video;
  summarizeButton.setAttribute('aria-busy', String(waiting));
  summarizeButton.querySelector('span').textContent = waiting ? '正在总结…' :
    element('summary').hidden ? '总结视频' : '重新总结';
  element('note').hidden = waiting || !element('summary').hidden;
}

// Every load owns a new snapshot. A delayed response must never update another video.
async function load() {
  const snapshot = {};
  current = snapshot;
  const start = performance.now();
  element('retry').disabled = element('json').disabled = element('txt').disabled = true;
  element('video').hidden = preview.hidden = element('summary').hidden = true;
  element('sections').replaceChildren();
  element('core-idea').textContent = summaryStatus.textContent = '';
  setWaiting(false);
  status.className = '';
  status.textContent = '正在识别当前视频…';
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (snapshot !== current) return;
    snapshot.tab = tab;
    if (!tab?.url) {
      throw new SubtitleError('TAB_ACCESS', '请在 B 站视频页点击工具栏中的扩展图标，允许读取当前视频。');
    }
    const video = await extractTab(tab, info => {
      if (snapshot === current) showVideo(info);
    });
    if (snapshot !== current) return;
    snapshot.video = video;
    const seconds = ((performance.now() - start) / 1000).toFixed(2);
    status.className = 'ready';
    status.textContent = `${video.subtitles.length} 条字幕 · ${video.language} · 耗时 ${seconds} 秒`;
    const first = video.subtitles[0];
    preview.querySelector('time').textContent = `${timestamp(first.start)} – ${timestamp(first.end)}`;
    preview.querySelector('blockquote').textContent = first.text;
    preview.open = true;
    preview.hidden = false;
    element('json').disabled = element('txt').disabled = summarizeButton.disabled = false;
  } catch (error) {
    if (snapshot !== current) return;
    status.className = 'error';
    status.textContent = message(error);
  } finally {
    if (snapshot === current) element('retry').disabled = false;
  }
}

async function download(format) {
  const snapshot = current;
  if (!snapshot.video) return;
  try {
    await assertCurrent(snapshot.tab);
    if (snapshot !== current) return;
    const file = exportFile(snapshot.video, format);
    const link = document.createElement('a');
    link.download = file.name;
    link.href = URL.createObjectURL(new Blob([file.text], { type: file.type + ';charset=utf-8' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch (error) {
    if (snapshot !== current) return;
    status.className = 'error';
    status.textContent = message(error);
  }
}

function textElement(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function referenceButton(snapshot, { segment, description }) {
  const button = document.createElement('button');
  button.className = 'reference';
  button.append(textElement('time', segment ? timestamp(segment.start) : '引用不可用'), textElement('span', description));
  button.disabled = !segment;
  if (!segment) return button;
  button.title = segment.text;
  button.addEventListener('click', async () => {
    if (current !== snapshot) return;
    element('sections').querySelector('.seek-error')?.remove();
    try {
      await seekTab(snapshot.tab, segment.start);
    } catch (error) {
      const hint = textElement('p', message(error));
      hint.className = 'seek-error';
      hint.setAttribute('role', 'alert');
      button.after(hint);
    }
  });
  return button;
}

function showSummary(snapshot, { coreIdea, sections }) {
  element('core-idea').textContent = coreIdea;
  element('sections').replaceChildren(...sections.map((section, index) => {
    const article = document.createElement('article');
    const heading = textElement('h2', section.title);
    heading.prepend(textElement('span', String(index + 1).padStart(2, '0')));
    article.append(heading, textElement('p', section.content));
    for (const ref of section.references) article.append(referenceButton(snapshot, ref));
    return article;
  }));
  preview.open = false;
  element('summary').hidden = false;
}

async function requestSummary() {
  const snapshot = current;
  if (!snapshot.video || summarizeButton.disabled) return;
  setWaiting(true);
  summaryStatus.className = '';
  summaryStatus.textContent = '正在等待本机 Harness 返回总结…';
  try {
    await assertCurrent(snapshot.tab);
    if (snapshot !== current) return;
    const summary = await summarize(snapshot.video);
    if (snapshot !== current) return;
    await assertCurrent(snapshot.tab);
    if (snapshot !== current) return;
    summaryStatus.textContent = '';
    showSummary(snapshot, summary);
    element('summary').scrollIntoView({ block: 'nearest' });
  } catch (error) {
    if (snapshot !== current) return;
    summaryStatus.className = 'error';
    summaryStatus.textContent = message(error);
  } finally {
    if (snapshot === current) setWaiting(false);
  }
}

element('retry').addEventListener('click', load);
element('json').addEventListener('click', () => download('json'));
element('txt').addEventListener('click', () => download('txt'));
summarizeButton.addEventListener('click', requestSummary);
chrome.tabs.onActivated.addListener(info => {
  if (info.windowId === windowId) load();
});
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (id !== current.tab?.id || !tab.active || (!change.url && change.status !== 'loading')) return;
  if (!samePart(current.tab.url, tab.url)) load();
});
chrome.runtime.onMessage.addListener(event => {
  if (event?.type === 'tab-granted' && event.tabId === current.tab?.id && !current.tab.url) load();
});
load();
