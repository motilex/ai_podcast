import { extractVideo, parseVideoUrl, resolveVideo } from './lib/bilibili.js';
import { SubtitleError } from './lib/subtitles.js';
import { fetchJson } from './lib/transport.js';

export function samePart(firstUrl, secondUrl) {
  try {
    const before = parseVideoUrl(firstUrl);
    const after = parseVideoUrl(secondUrl);
    return before.id === after.id && before.page === after.page;
  } catch {
    return false;
  }
}

function pageChanged() {
  return new SubtitleError('PAGE_CHANGED', '视频或分 P 已切换，请重新获取字幕。');
}

export async function assertCurrent(tab) {
  const current = await chrome.tabs.get(tab.id).catch(() => null);
  if (!current?.active || current.windowId !== tab.windowId || !samePart(tab.url, current.url)) {
    throw pageChanged();
  }
}

// Executed in the isolated world. Recheck the page inside the injection, since
// a single-page navigation can happen between tabs.get and executeScript.
function seekInPage(origin, id, page, seconds) {
  const url = new URL(location.href);
  const parts = url.searchParams.getAll('p');
  if (url.origin !== origin || url.pathname.replace(/\/$/, '') !== '/video/' + id ||
      parts.length > 1 || (parts[0] ?? '1') !== String(page)) return 'changed';

  const player = document.querySelector('.bpx-player-video-wrap :is(video, bwp-video), #bilibili-player :is(video, bwp-video)')
    ?? document.querySelector('video, bwp-video');
  if (!player || typeof player.currentTime !== 'number' || player.readyState === 0 ||
      seconds > player.duration) return 'unavailable';
  player.currentTime = seconds;
  return 'ok';
}

export async function seekTab(tab, seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new SubtitleError('BAD_TIME', '引用的字幕时间无效。');
  }
  await assertCurrent(tab);
  const { id, page } = parseVideoUrl(tab.url);
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: 'ISOLATED', func: seekInPage,
    args: [new URL(tab.url).origin, id, page, seconds],
  }).catch(() => []);
  if (injection?.result === 'changed') throw pageChanged();
  if (injection?.result !== 'ok') {
    throw new SubtitleError('SEEK_FAILED', '无法跳转，请先在当前页播放视频，待播放器就绪后重试。');
  }
}

function tabRequest(tab) {
  let target = { tabId: tab?.id };
  return async function request(url) {
    await assertCurrent(tab);
    let result;
    try {
      [result] = await chrome.scripting.executeScript({
        target, world: 'ISOLATED', func: fetchJson, args: [url],
      });
    } catch {
      throw new SubtitleError('TAB_ACCESS', '无法读取当前页面，请刷新视频页并重新打开扩展。');
    }
    if (!result?.result) throw new SubtitleError('TAB_ACCESS', '视频页未返回数据，请重新打开扩展。');
    // The next request must run in the same document, even after a reload.
    target = { tabId: tab.id, documentIds: [result.documentId] };
    return result.result;
  };
}

export async function resolveTab(tab) {
  const context = await resolveVideo(tab?.url, tabRequest(tab));
  await assertCurrent(tab);
  return context;
}

export async function extractTab(tab, onVideo) {
  const video = await extractVideo(tab?.url, { request: tabRequest(tab), onVideo });
  await assertCurrent(tab);
  return video;
}
