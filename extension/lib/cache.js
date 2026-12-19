import { readSummary } from './harness.js';
import { SubtitleError } from './subtitles.js';

const VERSION = 1;
const STORE = 'parts';
export const sourceNames = Object.freeze({
  bilibili: 'B 站 AI 字幕',
  'bilibili-cc': '播放器 CC 字幕',
  'bilibili-translation': 'B 站翻译字幕',
  'bilibili-player': '播放器字幕',
  whisper: '本地转写',
});
export const partKey = video => video.bvid + ':' + video.part.cid;

function validSegments(segments) {
  return Array.isArray(segments) && segments.length > 0 && segments.every((cue, index) =>
    cue?.id === index + 1 && typeof cue.text === 'string' &&
    Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.start >= 0 && cue.end >= cue.start &&
    (index === 0 || cue.start >= segments[index - 1].start));
}

export function transcriptRecord(video, { source, language, segments }) {
  if (!Object.hasOwn(sourceNames, source) || typeof language !== 'string' || !validSegments(segments)) {
    throw new SubtitleError('INVALID_TRANSCRIPT', '文字稿或字幕时间无效，未发送给 Harness。');
  }
  // Explicit projection keeps audio buffers, signed URLs and module internals out of storage.
  const { bvid, title, duration, url, part: { page, total, title: partTitle, cid } } = video;
  return {
    key: partKey(video), version: VERSION, createdAt: Date.now(),
    video: { bvid, title, duration, url, part: { page, total, title: partTitle, cid } },
    source, language,
    segments: segments.map(({ id, start, end, text }) => ({ id, start, end, text })),
  };
}

export function withSummary(record, reply) {
  readSummary(reply, record.segments); // validates the complete v0.1 response, including errors
  if (!reply.core_idea.trim() || !reply.session_id.trim()) {
    throw new SubtitleError('BAD_RESPONSE', '本地程序返回了空的核心观点或会话 ID。');
  }
  const summary = {
    success: true, core_idea: reply.core_idea, session_id: reply.session_id,
    sections: reply.sections.map(({ title, content, references }) => ({
      title, content, references: references.map(({ segment_id, description }) => ({ segment_id, description })),
    })),
  };
  return { ...record, summary, summarizedAt: Date.now() };
}

export function validRecord(video, record) {
  if (record?.version !== VERSION || record.key !== partKey(video) ||
      record.video?.bvid !== video.bvid || record.video?.part?.cid !== video.part.cid ||
      record.video.duration !== video.duration || !Number.isFinite(record.createdAt) ||
      !Object.hasOwn(sourceNames, record.source) || typeof record.language !== 'string' ||
      !validSegments(record.segments)) return null;
  if (record.summary) {
    try {
      readSummary(record.summary, record.segments);
      if (record.summary.core_idea.trim() && record.summary.session_id.trim()) return record;
    } catch { /* A damaged summary does not invalidate a good transcript. */ }
    return { ...record, summary: undefined, summarizedAt: undefined };
  }
  return record;
}

let database;
function openDatabase() {
  if (!database) {
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open('ai-podcast', 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' });
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); database = null; };
        resolve(db);
      };
      request.onerror = () => { database = null; reject(request.error); };
    });
  }
  return database;
}

// Resolve writes only after commit. A failed quota check must not start a paid request.
async function transaction(mode, operation) {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = operation(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    throw new SubtitleError('CACHE_FAILED', '本地缓存读写失败，请检查浏览器的存储空间后重试。');
  }
}

export const cache = {
  async read(video) {
    const record = await transaction('readonly', store => store.get(partKey(video)));
    return validRecord(video, record);
  },
  write: record => transaction('readwrite', store => store.put(record)),
  remove: video => transaction('readwrite', store => store.delete(partKey(video))),
};
