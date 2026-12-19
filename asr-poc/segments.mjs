// Convert per-window Whisper timestamps to absolute seconds on the input timeline.
export function toSegments({ windows, audioSeconds }) {
  const segments = [];
  let cursor = 0, windowTimestamps = 0, clippedEnds = 0;
  const ms = seconds => Math.round(seconds * 1000) / 1000;
  for (const { start, end, chunks } of windows) {
    if (start !== cursor || !(end > start)) throw Error('Discontinuous ASR at ' + cursor + 's');
    cursor = end;
    const cues = chunks.filter(c => c.text.trim()).map(({ timestamp: [left, right], text }) => {
      if (right != null && ms(start + right) > ms(end)) clippedEnds++;
      return {
        start: ms(start + (left ?? 0)),
        end: right == null ? ms(end) : ms(Math.min(start + right, end)),
        text: text.trim().replace(/\s+/g, ' '),
      };
    });
    if (!cues.length) throw Error('Empty ASR window at ' + start + 's');
    // If timestamps overlap or run backwards, keep all words and use the real input bounds.
    const invalid = cues.some((c, i) => !(c.start >= (i ? cues[i - 1].end : ms(start)) && c.end > c.start));
    if (invalid) {
      windowTimestamps++;
      cues.splice(0, cues.length, { start: ms(start), end: ms(end), text: cues.map(c => c.text).join(' ') });
    }
    for (const cue of cues) segments.push({ id: segments.length + 1, ...cue });
  }
  if (!segments.length || cursor !== audioSeconds) throw Error('Incomplete ASR timeline');
  return { segments, windowTimestamps, clippedEnds };
}
