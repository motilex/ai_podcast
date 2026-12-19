import { NATIVE_HOST } from './lib/harness.js';

const runnerURL = chrome.runtime.getURL('offscreen.html');
const panelURL = chrome.runtime.getURL('sidepanel.html');

// An already-loaded player can have requested its JSON before the panel opened.
// Only recover exact part-bound resources. A hash alone cannot identify a video.
async function observedSubtitle({ tabId, aid, video }) {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'ISOLATED', args: [String(aid) + video.part.cid],
    func: async prefix => {
      function matches(entry) {
        if (!entry.name.startsWith('https://aisubtitle.hdslb.com/bfs/ai_subtitle/prod/')) return false;
        const file = new URL(entry.name).pathname.split('/').pop();
        return file.startsWith(prefix) && /^[a-f0-9]{32}$/i.test(file.slice(prefix.length));
      }
      const recent = performance.getEntriesByType('resource').reverse().find(matches);
      if (recent || document.hidden) return recent?.name ?? null;
      // Briefly cover requests still in flight. Don't change player settings or
      // install a permanent network listener on every tab.
      return new Promise(resolve => {
        function finish(url) {
          observer.disconnect();
          clearTimeout(timer);
          resolve(url);
        }
        const observer = new PerformanceObserver(list => {
          const entry = list.getEntries().find(matches);
          if (entry) finish(entry.name);
        });
        const timer = setTimeout(() => finish(null), 500);
        observer.observe({ type: 'resource', buffered: true });
      });
    },
  });
  return injection?.result ?? null;
}

// Scope the ASR module's CDN referer to this extension's own audio fetches.
// Session rules survive worker suspension. Replacing the same ID is idempotent.
const AUDIO_RULE_ID = 122;
let audioReady;
function prepareAudio() {
  audioReady ??= chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [AUDIO_RULE_ID],
    addRules: [{
      id: AUDIO_RULE_ID, priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [{ header: 'referer', operation: 'set', value: 'https://www.bilibili.com/' }],
      },
      condition: {
        initiatorDomains: [chrome.runtime.id], requestDomains: ['bilivideo.com'],
        urlFilter: '|https://', requestMethods: ['get'], resourceTypes: ['xmlhttprequest'],
      },
    }],
  }).catch(error => { audioReady = null; throw error; });
  return audioReady;
}

chrome.action.onClicked.addListener(async tab => {
  await chrome.sidePanel.open({ windowId: tab.windowId });
  chrome.runtime.sendMessage({ type: 'tab-granted', tabId: tab.id }).catch(() => {});
});

// Serialize only the short delivery/teardown operations. The document, not the
// worker, owns running jobs, including when this worker goes idle between events.
let deliveries = Promise.resolve();
async function relay(message) {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [runnerURL],
  });
  if (message.action === 'release') {
    if (contexts.length && await chrome.runtime.sendMessage({ ...message, target: 'runner' })) {
      await chrome.offscreen.closeDocument();
    }
    return;
  }
  if (!contexts.length) {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html', reasons: ['WORKERS', 'BLOBS'],
      justification: '在侧边栏关闭后继续处理字幕，并为本地语音识别提供音频 Blob 和 Web Worker 环境。',
    });
  }
  return chrome.runtime.sendMessage({ ...message, target: 'runner' });
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target !== 'background' || sender.id !== chrome.runtime.id) return;
  if (sender.url === runnerURL && message.action === 'observed-url') {
    observedSubtitle(message.context).then(respond, () => respond(null));
    return true;
  }
  if (sender.url === runnerURL && message.action === 'prepare-audio') {
    prepareAudio().then(() => respond(true), () => respond(false));
    return true;
  }
  if (sender.url === runnerURL && message.action === 'notify') {
    chrome.notifications.create({
      type: 'basic', iconUrl: chrome.runtime.getURL('icon.png'), title: '总结完成',
      message: message.title,
    }).then(() => respond(true), () => respond(false));
    return true;
  }
  const release = sender.url === runnerURL && message.action === 'release';
  const command = sender.url === panelURL && ['inspect', 'refresh', 'summarize', 'cancel', 'clear'].includes(message.action);
  if (!release && !command) return;

  const result = deliveries.then(() => relay(message));
  deliveries = result.catch(() => {});
  result.then(state => respond({ state }), () => respond({ error: '无法连接后台任务，请重新打开扩展。' }));
  return true;
});

// Offscreen documents cannot call connectNative. A native port keeps the SW alive
// for the single v0.1 request and can be disconnected if the user cancels.
chrome.runtime.onConnect.addListener(client => {
  if (client.name !== 'summarize' || client.sender?.url !== runnerURL) return;
  let native;
  let finished = false;
  function finish(response) {
    if (finished) return;
    finished = true;
    native?.disconnect();
    if (response) client.postMessage(response);
  }
  client.onDisconnect.addListener(() => finish());
  client.onMessage.addListener(request => {
    if (finished || native || request.action !== 'summarize') return;
    try {
      native = chrome.runtime.connectNative(NATIVE_HOST);
      native.onMessage.addListener(reply => finish({ reply }));
      native.onDisconnect.addListener(() => {
        const reason = chrome.runtime.lastError?.message ?? '';
        let error = '本机 Harness 连接已中断，请检查会话后再重试。';
        if (/not found|not registered/i.test(reason)) error = '未找到本机 Harness，请确认已安装并注册 ' + NATIVE_HOST + '。';
        if (/forbidden|not allowed/i.test(reason)) error = 'Harness 未授权当前扩展，请核对本机配置中的扩展 ID。';
        finish({ error });
      });
      native.postMessage(request);
    } catch {
      finish({ error: '无法发送总结请求，请检查本机 Harness 和消息大小。' });
    }
  });
});
