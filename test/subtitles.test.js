import assert from 'node:assert/strict';
import test from 'node:test';
import {
  exportFile, normalizeSubtitles, timestamp, toJson, toText,
} from '../extension/lib/subtitles.js';

test('stable order, 1-based IDs, no editing or deduplication', () => {
  const first = { from: 0.52, to: 3.86, content: '  原文\n保留\t标点！ ' };
  const sameStart = { from: 0.52, to: 1, content: '' };
  const body = [{ from: 2.12345, to: 4.56789, content: '👩‍💻' }, first, sameStart, first];
  const copy = structuredClone(body);
  const subtitles = normalizeSubtitles(body);
  assert.deepEqual(body, copy);
  assert.deepEqual(subtitles, [
    { id: 1, start: 0.52, end: 3.86, text: first.content },
    { id: 2, start: 0.52, end: 1, text: '' },
    { id: 3, start: 0.52, end: 3.86, text: first.content },
    { id: 4, start: 2.12345, end: 4.56789, text: '👩‍💻' },
  ]);
  assert.deepEqual(JSON.parse(toJson({ subtitles })), { subtitles });
  assert.equal(toText({ subtitles: [subtitles[0]] }), '[00:00:00.520 - 00:00:03.860]   原文\n保留\t标点！ \n');
});

test('TXT carries rounding into minutes and hours without a 24-hour wrap', () => {
  assert.equal(timestamp(0), '00:00:00.000');
  assert.equal(timestamp(59.9999), '00:01:00.000');
  assert.equal(timestamp(3599.9999), '01:00:00.000');
  assert.equal(timestamp(8685.3), '02:24:45.300');
  assert.equal(timestamp(360000.12345), '100:00:00.123');
});

test('missing and malformed bodies cannot silently become partial exports', () => {
  assert.throws(() => normalizeSubtitles(null), { code: 'INVALID_BODY' });
  assert.throws(() => normalizeSubtitles([]), { code: 'EMPTY_BODY' });
  const good = { from: 0, to: 1, content: 'a' };
  for (const bad of [null, { from: -0.5 }, { to: Infinity }, { content: 42 }, { from: 2 }, { to: '1' }]) {
    const cue = bad && { ...good, ...bad };
    assert.throws(() => normalizeSubtitles([good, cue]), { code: 'INVALID_CUE', message: /第 2 条/ });
  }
});

test('filenames use the BV and selected part only', () => {
  const data = { title: 'x/y:?', bvid: 'BV1qW4y1a7fU', part: { page: 2 }, subtitles: [] };
  assert.equal(exportFile(data, 'json').name, 'BV1qW4y1a7fU-P2.json');
  assert.equal(exportFile(data, 'txt').name, 'BV1qW4y1a7fU-P2.txt');
  assert.throws(() => exportFile(data, 'html'), TypeError);
});
