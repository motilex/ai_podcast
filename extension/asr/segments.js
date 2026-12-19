// Convert per-window Whisper timestamps to absolute seconds on the input timeline.
export function toSegments(windows, audioSeconds) {
  const segments = [];
  let cursor = 0;
  const ms = seconds => Math.round(seconds * 1000) / 1000;
  for (const { start, end, chunks } of windows) {
    if (start !== cursor || !(end > start)) throw Error('音频识别窗口不连续。');
    cursor = end;
    const cues = chunks.filter(c => c.text.trim()).map(({ timestamp: [left, right], text }) => ({
      start: ms(start + (left ?? 0)),
      end: right == null ? ms(end) : ms(Math.min(start + right, end)),
      text: text.trim().replace(/\s+/g, ' '),
    }));
    if (!cues.length) continue; // silence
    // If timestamps overlap or run backwards, keep all words and use the real input bounds.
    const invalid = cues.some((c, i) => !(c.start >= (i ? cues[i - 1].end : ms(start)) && c.end > c.start));
    if (invalid) {
      cues.splice(0, cues.length, { start: ms(start), end: ms(end), text: cues.map(c => c.text).join(' ') });
    }
    for (const cue of cues) segments.push({ id: segments.length + 1, ...cue });
  }
  if (cursor !== audioSeconds) throw Error('音频未完整处理。');
  if (!segments.length) throw Error('没有识别出英文语音。');
  return segments;
}
