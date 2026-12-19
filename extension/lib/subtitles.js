export class SubtitleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SubtitleError';
    this.code = code;
  }
}

// Preserve the original strings, including whitespace, embedded newlines and duplicates.
export function normalizeSubtitles(body) {
  if (!Array.isArray(body)) {
    throw new SubtitleError('INVALID_BODY', '字幕文件缺少有效的 body 列表，无法读取。');
  }
  if (body.length === 0) {
    throw new SubtitleError('EMPTY_BODY', '找到了 AI 字幕轨，但字幕文件中没有任何条目。');
  }
  return body.map((cue, index) => {
    const { from, to, content } = cue ?? {};
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to < from ||
        typeof content !== 'string') {
      throw new SubtitleError('INVALID_CUE', `原字幕第 ${index + 1} 条的时间或文字无效，已停止导出。`);
    }
    return { start: from, end: to, text: content };
  })
    .sort((a, b) => a.start - b.start)
    .map((cue, index) => ({ id: index + 1, ...cue }));
}

export function timestamp(seconds) {
  // Round the entire time first, so 59.9999 carries into the next minute.
  const ms = Math.round(seconds * 1000);
  const two = n => String(n).padStart(2, '0');
  const hours = two(Math.floor(ms / 3600000));
  const minutes = two(Math.floor(ms / 60000) % 60);
  const secs = two(Math.floor(ms / 1000) % 60);
  return `${hours}:${minutes}:${secs}.${String(ms % 1000).padStart(3, '0')}`;
}

export function toText({ subtitles }) {
  return subtitles.map(({ start, end, text }) =>
    `[${timestamp(start)} - ${timestamp(end)}] ${text}\n`
  ).join('');
}

export function toJson(video) {
  return JSON.stringify(video, null, 2) + '\n';
}

export function exportFile(video, format) {
  const stem = `${video.bvid}-P${video.part.page}`;
  if (format === 'json') return { name: stem + '.json', type: 'application/json', text: toJson(video) };
  if (format === 'txt') return { name: stem + '.txt', type: 'text/plain', text: toText(video) };
  throw new TypeError('仅支持 json 和 txt。');
}
