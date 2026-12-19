import { transcribeVideo } from './asr/index.js';
import { fetchSubtitles } from './lib/bilibili.js';
import { fetchJson } from './lib/transport.js';
import { webTracks } from './lib/web-tracks.js';
import { cache } from './lib/cache.js';
import { createJobs } from './lib/jobs.js';

// Only the lightweight ASR entry point is imported here. The module creates its
// worker and loads Whisper on demand after confirming there is no subtitle.
async function transcribe(video, { signal, onProgress }) {
  signal.throwIfAborted();
  if (!await background({ action: 'prepare-audio' })) {
    throw new Error('无法准备音轨请求，请检查扩展的音频域名和网络规则权限。');
  }
  signal.throwIfAborted();
  return transcribeVideo(video, { signal, onProgress });
}

function send(request, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const port = chrome.runtime.connect({ name: 'summarize' });
    const timer = setTimeout(() => finish(new Error('等待总结超时，请先检查 Harness 会话，避免重复提交。')), 600000);
    function finish(error, result) {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      port.disconnect();
      if (error) reject(error);
      else resolve(result);
    }
    const cancel = () => finish(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    port.onMessage.addListener(({ error, reply }) => finish(error ? new Error(error) : null, reply));
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      finish(new Error('后台连接已中断，请先检查 Harness 会话，避免重复提交。'));
    });
    try {
      port.postMessage(request);
    } catch {
      finish(new Error('无法发送文字稿，请检查消息大小。'));
    }
  });
}

const events = new BroadcastChannel('ai-podcast-jobs');
const background = message => chrome.runtime.sendMessage({ target: 'background', ...message }).catch(() => {});
let releaseTimer;
let activity = 0;
function scheduleRelease() {
  clearTimeout(releaseTimer);
  const generation = ++activity;
  if (jobs.idle()) {
    releaseTimer = setTimeout(() => background({ action: 'release', generation }), 90000);
  }
}

const jobs = createJobs({
  cache, transcribe, send,
  subtitles: (context, signal) => fetchSubtitles(context, url => fetchJson(url, signal), {
    webTracks: () => webTracks(context, signal),
    observedUrl: () => background({ action: 'observed-url', context }),
  }),
  publish(state) {
    // Only small progress events cross contexts. The panel reads the transcript from IndexedDB.
    events.postMessage(state);
    scheduleRelease();
  },
  notify(video) {
    const part = video.part.total > 1 ? ' · P' + video.part.page : '';
    background({ action: 'notify', title: video.title + part });
  },
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target !== 'runner' || sender.id !== chrome.runtime.id) return;
  if (message.action === 'release') {
    respond(message.generation === activity && jobs.idle());
    return;
  }
  const state = jobs.command(message.action, message.context);
  scheduleRelease();
  respond(state);
});
