import { normalizeSubtitles, SubtitleError } from './subtitles.js';
import { api, fetchJson, readJson } from './transport.js';

const BV = /^BV[a-zA-Z0-9]{10}$/;
const VIDEO_HOSTS = new Set(['www.bilibili.com', 'bilibili.com', 'm.bilibili.com']);

export function parseVideoUrl(href) {
  let url;
  try { url = new URL(href); } catch { /* handled below */ }
  const id = url?.pathname.match(/^\/video\/([^/]+)\/?$/)?.[1];
  if (!url || url.protocol !== 'https:' || !VIDEO_HOSTS.has(url.hostname) ||
      url.port || url.username || url.password || (!BV.test(id) && !/^av[1-9]\d*$/.test(id))) {
    throw new SubtitleError('NOT_VIDEO', '请在 B 站普通视频播放页打开扩展，地址应包含 /video/BV… 或 /video/av… 。');
  }
  const p = url.searchParams.get('p') ?? '1';
  if (!/^[1-9]\d*$/.test(p) || !Number.isSafeInteger(Number(p)) || url.searchParams.getAll('p').length > 1) {
    throw new SubtitleError('INVALID_PART', '网址中的分 P 参数有误，请重新选择分 P。');
  }
  return { id, page: Number(p) };
}

function videoInfo(view, { id, page }) {
  const { bvid, aid, title, pages, rights } = view;
  if (!BV.test(bvid) || !Number.isSafeInteger(aid) || aid <= 0 || typeof title !== 'string' ||
      !Array.isArray(pages) || !pages.length || !rights) {
    throw new SubtitleError('INVALID_VIDEO', '缺少视频信息或分 P 列表，无法确认当前视频。');
  }
  if (id !== bvid && id !== `av${aid}`) throw new SubtitleError('MISMATCH', '视频信息与当前网址不符，请刷新页面。');
  if (view.state !== 0 || view.is_upower_exclusive || view.is_upower_exclusive_with_qa ||
      view.is_upower_preview || view.is_chargeable_season ||
      rights.pay || rights.arc_pay || rights.ugc_pay || rights.ugc_pay_preview || view.redirect_url) {
    throw new SubtitleError('RESTRICTED', '该视频标记为受限、付费或跳转内容，当前版本仅处理公开普通视频。');
  }
  if (rights.is_stein_gate) throw new SubtitleError('INTERACTIVE', '互动视频的分支无法通过分 P 确定，暂不支持。');

  const item = pages.find(part => part?.page === page);
  if (!item) throw new SubtitleError('INVALID_PART', `找不到 P${page}，该视频共 ${pages.length} P。`);
  const duration = item.duration ?? (pages.length === 1 ? view.duration : undefined);
  if (!Number.isSafeInteger(item.cid) || item.cid <= 0 || !Number.isFinite(duration) || duration <= 0 ||
      typeof item.part !== 'string') {
    throw new SubtitleError('INVALID_VIDEO', '当前分 P 的编号、标题或时长缺失，无法确认字幕归属。');
  }
  const url = `https://www.bilibili.com/video/${bvid}/` + (pages.length > 1 ? `?p=${page}` : '');
  return { title, bvid, url, duration, part: { page, total: pages.length, title: item.part, cid: item.cid } };
}

function trackList(data, aid, video) {
  if ((data.cid != null && data.cid !== video.part.cid) || (data.aid != null && data.aid !== aid) ||
      (data.bvid != null && data.bvid !== video.bvid)) {
    throw new SubtitleError('MISMATCH', 'B 站返回的字幕信息与当前视频或分 P 不符，已停止导出。');
  }
  const tracks = data.subtitle?.subtitles;
  // For videos without tracks, dm/view uses null while the player uses [].
  if (tracks === null) return [];
  if (!Array.isArray(tracks) || tracks.some(t => !t || typeof t.lan !== 'string')) {
    throw new SubtitleError('INVALID_TRACKS', '未能识别 B 站返回的字幕列表，无法判断有无字幕。');
  }
  return tracks;
}

export function trackSource(track) {
  const label = track.lan_doc ?? '';
  if (Number(track.ai_type) > 0 || /翻[译譯]|translat/i.test(label)) return 'bilibili-translation';
  if (track.type != null ? Number(track.type) === 1 :
    /^ai-/i.test(track.lan) || /自动生成|自動生成|auto.generated/i.test(label)) return 'bilibili';
  return 'bilibili-cc';
}

const available = track => !track.is_lock && typeof track.subtitle_url === 'string' && track.subtitle_url;
const original = track => trackSource(track) === 'bilibili';

function rank(track) {
  const source = trackSource(track);
  if (source === 'bilibili') return track.lan === 'ai-zh' ? 0 : 1;
  if (source === 'bilibili-cc') return /原[语語]言|原声|original/i.test(track.lan_doc) ? 1 : 2;
  return /^ai-zh/.test(track.lan) ? 3 : 4;
}

function subtitleUrl(track, aid, cid) {
  const raw = track.subtitle_url;
  let url;
  try { url = new URL(raw.startsWith('//') ? 'https:' + raw : raw); } catch { /* handled below */ }
  const unsupported = new SubtitleError('UNSUPPORTED_URL', '字幕地址不属于已支持的 B 站字幕服务。');
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.port || url.username || url.password ||
      url.hostname !== 'aisubtitle.hdslb.com') throw unsupported;

  // Translations and manual CC use opaque file names. Accept those only from
  // the part-specific track list; a page resource must embed the aid and cid.
  const path = url.pathname;
  const match = path.match(/^\/bfs\/ai_subtitle\/prod\/(\d+)[0-9a-f]{32}$/i);
  if (match) {
    if (match[1] !== `${aid}${cid}`) {
      throw new SubtitleError('MISMATCH', '字幕文件与当前分 P 不匹配，已停止请求。');
    }
  } else if (!(trackSource(track) === 'bilibili-translation' && /^\/bfs\/ai_subtitle\/prod\/[0-9a-f]{32}$/i.test(path)) &&
             !/^\/bfs\/subtitle\/[0-9a-f]+\.json$/i.test(path)) {
    throw unsupported;
  }
  url.protocol = 'https:';
  return url.href;
}

// Resolve the selected CID and check access before reading any cached content.
export async function resolveVideo(href, request = fetchJson) {
  const page = parseVideoUrl(href);
  const query = BV.test(page.id) ? { bvid: page.id } : { aid: page.id.slice(2) };
  const view = await api(request, 'web-interface/view', query, '读取视频信息');
  return { video: videoInfo(view, page), aid: view.aid };
}

export async function fetchSubtitles(context, request = fetchJson, alternatives) {
  const { video, aid } = context;
  const { bvid, part: { cid } } = video;
  const dm = await api(request, 'v2/dm/view', { aid, oid: cid, type: 1 }, '读取分 P 字幕列表');
  const tracks = [...trackList(dm, aid, video)];
  const hasOriginal = () => tracks.some(t => original(t) && available(t));

  // Before settling for another language, check the player's own indexes.
  // A secondary lookup failure cannot turn the absence of tracks into proof.
  async function supplement(lookup) {
    try {
      tracks.push(...await lookup());
    } catch (error) {
      if (!tracks.some(available) || error.name === 'AbortError' || error.code === 'MISMATCH') throw error;
    }
  }
  if (!tracks.length || (alternatives && !hasOriginal())) {
    await supplement(async () => {
      const player = await api(request, 'player/wbi/v2', { bvid, cid }, '查询播放器字幕');
      return trackList(player, aid, video);
    });
  }
  if (alternatives && !hasOriginal()) {
    await supplement(alternatives.webTracks);
    if (!tracks.length) {
      const url = await alternatives.observedUrl();
      if (url) tracks.push({ lan: 'und', subtitle_url: url, observed: true });
    }
  }
  if (!tracks.length) throw new SubtitleError('NO_SUBTITLES', 'B 站未提供当前分 P 的独立字幕。');

  // Keep the original-only contract for standalone extractVideo/CLI callers.
  const candidates = alternatives ? tracks : tracks.filter(original);
  if (!candidates.length) throw new SubtitleError('NO_AI', '当前分 P 没有原语言的 AI 自动生成字幕。');
  if (candidates.every(t => t.is_lock)) throw new SubtitleError('LOCKED', '当前分 P 的字幕已锁定，无法读取。');
  const urls = new Set();
  let failure;
  for (const track of candidates.filter(available).sort((a, b) => rank(a) - rank(b))) {
    try {
      const url = subtitleUrl(track, aid, cid);
      if (urls.has(url)) continue;
      urls.add(url);
      const file = await readJson(request, url, '获取字幕文件');
      const result = { ...video, language: track.lan, subtitles: normalizeSubtitles(file.body) };
      if (alternatives) result.source = track.observed ? 'bilibili-player' : trackSource(track);
      return result;
    } catch (error) {
      if (!['UNSUPPORTED_URL', 'EMPTY_BODY', 'HTTP_ERROR'].includes(error.code)) throw error;
      failure = error;
    }
  }
  throw failure ?? new SubtitleError('NO_URL', '有字幕记录，但 B 站未提供可用的字幕文件地址。');
}

export async function extractVideo(href, { request = fetchJson, onVideo } = {}) {
  const context = await resolveVideo(href, request);
  onVideo?.(context.video);
  return fetchSubtitles(context, request);
}
