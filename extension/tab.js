import { extractVideo, parseVideoUrl } from './lib/bilibili.js';
import { SubtitleError } from './lib/subtitles.js';
import { fetchJson } from './lib/transport.js';

export async function assertCurrent(tab) {
  const changed = new SubtitleError('PAGE_CHANGED', '视频或分 P 已切换，请重新获取字幕。');
  const current = await chrome.tabs.get(tab.id).catch(() => null);
  if (!current?.active || !current.url) throw changed;
  const before = parseVideoUrl(tab.url);
  const after = parseVideoUrl(current.url);
  if (before.id !== after.id || before.page !== after.page) throw changed;
}

export async function extractTab(tab, onVideo) {
  let target = { tabId: tab?.id };
  async function request(url) {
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
  }
  const video = await extractVideo(tab?.url, { request, onVideo });
  await assertCurrent(tab);
  return video;
}
