// Public DASH audio only. Do not persist CDN URLs or forward the user's cookies.
async function metadata(path, params, signal) {
  const url = 'https://api.bilibili.com/x/' + path + '?' + new URLSearchParams(params);
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  });
  if (!response.ok) throw Error('获取 B 站音轨信息失败，HTTP ' + response.status);
  const { code, data } = await response.json();
  if (code !== 0 || !data) throw Error('B 站未提供公开音轨信息，错误码 ' + code);
  return data;
}

function audioUrls(tracks) {
  const urls = new Set();
  if (!Array.isArray(tracks)) return urls;
  const aac = tracks.filter(t => t.codecs?.startsWith('mp4a.')).sort((a, b) => b.bandwidth - a.bandwidth);
  for (const t of aac) {
    for (const raw of [t.baseUrl ?? t.base_url, ...(t.backupUrl ?? t.backup_url ?? [])]) {
      let url;
      try { url = new URL(raw); } catch { continue; }
      if (url.protocol === 'https:' && url.hostname.endsWith('.bilivideo.com') &&
          !url.port && !url.username && !url.password) urls.add(url.href);
    }
  }
  return urls;
}

async function readAudio(response, signal, report) {
  const length = Number(response.headers.get('content-length'));
  const reader = response.body.getReader();
  const blocks = [];
  let bytes = 0;
  let percent = -1;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      signal.throwIfAborted();
      blocks.push(value);
      bytes += value.byteLength;
      const current = length ? Math.min(99, Math.floor(bytes * 100 / length)) : null;
      if (current !== percent) {
        percent = current;
        report('downloading', length ? percent / 100 : null, '正在下载独立音轨');
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (!bytes || (length && bytes !== length)) throw Error('音频下载不完整，请重试。');
  return new Blob(blocks, { type: 'audio/mp4' });
}

// Resolve and validate the public part before starting a potentially large
// model load. Once the CDN accepts the stream, the caller can do both in parallel.
export async function openAudio({ bvid, cid }, signal, report) {
  report('downloading', 0, '正在获取 B 站音轨信息');
  const view = await metadata('web-interface/view', { bvid }, signal);
  const part = view.pages?.find(p => p.cid === cid);
  if (view.bvid !== bvid || !part || !(part.duration > 0)) {
    throw Error('视频或分 P 与所选音轨不一致，请刷新页面。');
  }
  if (view.state !== 0 || view.redirect_url || view.is_upower_exclusive || view.is_upower_exclusive_with_qa ||
      view.is_upower_preview || view.is_chargeable_season || view.rights?.is_stein_gate || view.rights?.pay ||
      view.rights?.arc_pay || view.rights?.ugc_pay || view.rights?.ugc_pay_preview) {
    throw Error('仅支持公开普通视频的独立音轨。');
  }
  const play = await metadata('player/playurl', { bvid, cid, fnval: 16, fnver: 0, fourk: 0 }, signal);
  const duration = play.timelength / 1000;
  if (!Number.isFinite(duration) || duration <= 0 || Math.abs(duration - part.duration) > 2) {
    throw Error('播放接口未返回当前分 P 的完整音轨。');
  }
  const urls = audioUrls(play.dash?.audio);
  if (!urls.size) throw Error('没有可用的独立 AAC 音轨。');
  const failures = new Set();
  for (const url of urls) {
    signal.throwIfAborted();
    let response;
    try {
      response = await fetch(url, {
        credentials: 'omit', cache: 'no-store', redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(600000)]),
      });
    } catch {
      signal.throwIfAborted();
      failures.add('网络错误');
      continue;
    }
    if (response.status !== 200 || !response.body) {
      failures.add('HTTP ' + response.status);
      await response.body?.cancel();
      continue;
    }
    return { response, duration };
  }
  throw Error('无法下载音轨（' + [...failures].join('、') + '），请检查音频域名权限和后台 Referer 规则。');
}

export async function downloadAudio({ response, duration }, signal, report) {
  const audio = await readAudio(response, signal, report);
  report('downloading', 1, '独立音轨下载完成');
  return { audio, duration };
}
