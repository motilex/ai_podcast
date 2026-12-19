import { assertCurrent, resolveTab, samePart, seekTab } from './tab.js';
import { exportFile, SubtitleError, timestamp } from './lib/subtitles.js';
import { readSummary } from './lib/harness.js';
import { cache, partKey, sourceNames } from './lib/cache.js';

const element = id => document.getElementById(id);
const status = element('status');
const summaryStatus = element('summary-status');
const summarizeButton = element('summarize');
const preview = element('preview');
const { id: windowId } = await chrome.windows.getCurrent();
let current;

const labels = {
  checking: '正在检查本地缓存', subtitles: '正在获取字幕', saving_transcript: '正在保存文字稿',
  starting_asr: '正在启动本地转写', downloading: '正在下载音频', loading_model: '正在加载语音模型',
  decoding: '正在解码音频', transcribing: '正在进行本地语音识别', transcribed: '转写完成',
  summarizing: '正在生成总结', saving_summary: '正在保存总结', completed: '总结完成',
  failed: '任务失败', cancelling: '正在取消任务', cancelled: '任务已取消', clearing: '正在清除缓存',
};
const events = new BroadcastChannel('ai-podcast-jobs');
events.onmessage = ({ data }) => receive(current, data);

function message(error) {
  return error instanceof SubtitleError ? error.message : '操作失败，请刷新视频页后重试。';
}

function showVideo(info) {
  const { page, total, title } = info.part;
  element('title').textContent = info.title;
  element('meta').textContent = `${info.bvid} · P${page}/${total} · ${timestamp(info.duration).split('.')[0]}`;
  element('part').textContent = total > 1 ? title : '';
  element('video').hidden = false;
}

function resetContent() {
  element('json').disabled = element('txt').disabled = true;
  element('cache').hidden = preview.hidden = element('summary').hidden = true;
  element('sections').replaceChildren();
  element('core-idea').textContent = preview.querySelector('blockquote').textContent = '';
}

function showRecord(snapshot, record) {
  const { source, language, segments, summary } = record;
  snapshot.video = { ...snapshot.context.video, language, subtitles: segments };
  const label = sourceNames[source];
  status.className = 'ready';
  status.textContent = `${segments.length} 条 · ${label} · ${language}`;
  const first = segments[0];
  preview.querySelector('time').textContent = `${timestamp(first.start)} – ${timestamp(first.end)}`;
  preview.querySelector('blockquote').textContent = first.text;
  preview.open = !summary;
  preview.hidden = element('cache').hidden = false;
  element('json').disabled = element('txt').disabled = false;
  if (summary) showSummary(snapshot, readSummary(summary, segments));
}

function render(state) {
  const { busy, requested, stage, progress, detail } = state;
  const waiting = busy && requested;
  element('retry').disabled = element('clear').disabled = busy;
  summarizeButton.disabled = waiting || ['clearing', 'cancelling'].includes(stage);
  summarizeButton.setAttribute('aria-busy', String(waiting));
  summarizeButton.querySelector('span').textContent =
    waiting ? '正在处理…' : state.hasSummary ? '查看总结' : '总结视频';
  element('note').hidden = busy || state.hasSummary;
  if (!state.hasTranscript) {
    status.className = '';
    if (stage === 'absent') status.textContent = 'B 站未提供当前分 P 的独立字幕。点击「总结视频」将自动在本机转写。';
    else if (stage === 'cleared') status.textContent = '已清除当前分 P 的本地缓存。可重新检查字幕或总结视频。';
    else if (['checking', 'subtitles', 'saving_transcript'].includes(stage)) status.textContent = labels[stage] + '…';
    else status.textContent = '当前分 P 暂无可导出的文字稿。';
  }
  element('task').hidden = !labels[stage] || (busy && !requested && stage !== 'clearing');
  element('cancel').hidden = !waiting || ['cancelling', 'saving_summary'].includes(stage);
  const known = Number.isFinite(progress);
  summaryStatus.className = stage === 'failed' ? 'error' : '';
  summaryStatus.textContent = (labels[stage] || '') + (known ? ' · ' + Number((progress * 100).toFixed(1)) + '%' : '');
  const bar = element('progress');
  bar.hidden = !waiting;
  if (known) bar.value = progress;
  else bar.removeAttribute('value');
  const hint = stage === 'summarizing' ? '请求已发出，取消不保证撤销已产生的费用。' :
    waiting ? '切换标签页或关闭侧边栏后仍会继续。' : '';
  element('detail').textContent = detail && detail !== labels[stage] ? detail : hint;
}

function showFailure(error) {
  element('retry').disabled = false;
  summarizeButton.disabled = !current.context;
  summarizeButton.setAttribute('aria-busy', 'false');
  summarizeButton.querySelector('span').textContent = '总结视频';
  element('task').hidden = false;
  element('cancel').hidden = element('progress').hidden = true;
  summaryStatus.className = 'error';
  summaryStatus.textContent = '任务失败';
  element('detail').textContent = message(error);
  if (!current.video) status.textContent = '';
}

async function receive(snapshot, state) {
  if (!state || snapshot !== current || snapshot?.key !== state.key ||
      state.revision <= snapshot.revision) return;
  snapshot.revision = state.revision;
  try {
    if (!state.hasTranscript) {
      snapshot.video = null;
      resetContent();
    } else if (!snapshot.video || (state.hasSummary && element('summary').hidden)) {
      const record = await cache.read(snapshot.context.video);
      if (snapshot !== current || snapshot.revision !== state.revision) return;
      if (!record) throw new SubtitleError('CACHE_MISS', '当前分 P 的缓存已失效，请重新检查。');
      showRecord(snapshot, record);
    }
    render(state);
    if (state.stage === 'completed' && state.requested && !state.detail) {
      element('summary').scrollIntoView({ block: 'nearest' });
    }
  } catch (error) {
    if (snapshot === current && snapshot.revision === state.revision) showFailure(error);
  }
}

async function command(action, snapshot = current) {
  if (!snapshot.context) return;
  try {
    if (action !== 'cancel') await assertCurrent(snapshot.tab);
    if (snapshot !== current) return;
    const reply = await chrome.runtime.sendMessage({ target: 'background', action, context: snapshot.context });
    if (snapshot !== current) return;
    if (!reply?.state) throw new SubtitleError('RUNNER', reply?.error || '后台任务不可用，请重新检查。');
    await receive(snapshot, reply.state);
  } catch (error) {
    if (snapshot === current) showFailure(error);
  }
}

// The active tab selects a view of the background work. It never owns the task.
async function load(action = 'inspect') {
  const snapshot = { revision: 0 };
  current = snapshot;
  resetContent();
  element('retry').disabled = summarizeButton.disabled = true;
  element('video').hidden = element('task').hidden = element('note').hidden = true;
  summarizeButton.setAttribute('aria-busy', 'false');
  summarizeButton.querySelector('span').textContent = '总结视频';
  status.className = '';
  status.textContent = '正在识别当前视频…';
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (snapshot !== current) return;
    snapshot.tab = tab;
    if (!tab?.url) {
      throw new SubtitleError('TAB_ACCESS', '请在 B 站视频页点击工具栏中的扩展图标，允许读取当前视频。');
    }
    const context = await resolveTab(tab);
    if (snapshot !== current) return;
    snapshot.context = { ...context, tabId: tab.id };
    snapshot.key = partKey(context.video);
    showVideo(context.video);
    await command(action, snapshot);
  } catch (error) {
    if (snapshot === current) showFailure(error);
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

element('retry').addEventListener('click', () => load('refresh'));
element('json').addEventListener('click', () => download('json'));
element('txt').addEventListener('click', () => download('txt'));
element('cancel').addEventListener('click', () => command('cancel'));
element('clear').addEventListener('click', () => command('clear'));
summarizeButton.addEventListener('click', () => {
  if (!element('summary').hidden) element('summary').scrollIntoView();
  else command('summarize');
});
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
