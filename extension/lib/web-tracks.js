import { SubtitleError } from './subtitles.js';
import { api, readJson } from './transport.js';

const invalid = () => new SubtitleError('INVALID_TRACKS', '播放器字幕清单格式异常，无法确认是否有字幕。');

// The web player endpoint returns a protobuf envelope. Only the list and track
// fields are needed. Never treat an unknown envelope or truncated varint as empty.
function fields(bytes) {
  let pos = 0;
  function integer() {
    let value = 0;
    for (let shift = 0; shift < 70 && pos < bytes.length; shift += 7) {
      const byte = bytes[pos++];
      value += (byte & 127) * 2 ** shift;
      if (!(byte & 128)) return value;
    }
    throw invalid();
  }
  const entries = [];
  while (pos < bytes.length) {
    const tag = integer();
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    if (!field || field > 0x1fffffff) throw invalid();
    if (wire === 0) {
      entries.push([field, integer()]);
    } else {
      const size = wire === 2 ? integer() : wire === 1 ? 8 : wire === 5 ? 4 : -1;
      if (size < 0 || size > bytes.length - pos) throw invalid();
      if (wire === 2) entries.push([field, bytes.subarray(pos, pos + size)]);
      pos += size;
    }
  }
  return entries;
}

export function decodeTracks(bytes) {
  const data = fields(bytes).find(([id]) => id === 1)?.[1];
  if (!(data instanceof Uint8Array)) throw invalid();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const tracks = [];
  for (const [id, value] of fields(data)) {
    if (id !== 3) continue;
    if (!(value instanceof Uint8Array)) throw invalid();
    const item = new Map(fields(value));
    const text = key => {
      const field = item.get(key);
      if (field === undefined) return '';
      if (!(field instanceof Uint8Array)) throw invalid();
      try { return decoder.decode(field); } catch { throw invalid(); }
    };
    const lan = text(3);
    if (!lan) throw invalid();
    tracks.push({ lan, lan_doc: text(4), subtitle_url: text(5),
      type: item.get(7), ai_type: item.get(9), ai_status: item.get(10) });
  }
  if (!tracks.length && (data.length || bytes.length !== 2)) throw invalid();
  return tracks;
}

export async function webTracks({ aid, video }, signal) {
  const query = new URLSearchParams({
    oid: video.part.cid, pid: aid, context_ext: JSON.stringify({ video_type: 1 }),
    type: 1, cur_production_type: 0, playlist_switch: 0,
  });
  const path = 'v2/subtitle/web/view';
  const stage = '读取播放器字幕清单';
  let bytes, response;
  try {
    const timeout = AbortSignal.timeout(15000);
    response = await fetch('https://api.bilibili.com/x/' + path + '?' + query, {
      credentials: 'include', cache: 'no-store', redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.ok) bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    signal?.throwIfAborted();
    throw new SubtitleError('NETWORK', error.name === 'TimeoutError' ? stage + '超时。' : stage + '失败，请检查网络。');
  }
  if (!response.ok) return readJson(async () => ({ status: response.status }), '', stage);
  if (bytes[0] === 123 || /json/i.test(response.headers.get('content-type'))) {
    let json;
    try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw invalid(); }
    const data = await api(async () => ({ json }), path, query, stage);
    if ((data.cid != null && data.cid !== video.part.cid) || (data.aid != null && data.aid !== aid) ||
        (data.bvid != null && data.bvid !== video.bvid)) throw invalid();
    const tracks = data.subtitle?.subtitles ?? data.subtitles;
    if (!Array.isArray(tracks) || tracks.some(track => !track?.lan)) throw invalid();
    return tracks;
  }
  return decodeTracks(bytes);
}
