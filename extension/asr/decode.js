export const RATE = 16000;

// A DASH AAC file consists of an initialization segment, then independent
// moof/mdat pairs. Reuse ftyp + moov, omitting the original whole-file index.
function* parts(bytes) {
  const view = new DataView(bytes);
  let initEnd = 0, start = 0;
  for (let pos = 0; pos < bytes.byteLength;) {
    if (pos + 8 > bytes.byteLength) throw Error('音频分片头不完整。');
    let size = view.getUint32(pos);
    const type = view.getUint32(pos + 4);
    if (size === 1) size = Number(view.getBigUint64(pos + 8));
    if (size === 0) size = bytes.byteLength - pos;
    if (size < 8 || pos + size > bytes.byteLength) throw Error('音频分片长度异常。');
    if (type === 0x6d6f6f76) initEnd = pos + size; // moov
    if (type === 0x6d6f6f66) { // moof
      if (!initEnd) throw Error('音轨缺少初始化信息。');
      if (!start) start = pos;
      if (pos - start >= 2 * 1024 * 1024) {
        yield { start, end: pos, initEnd };
        start = pos;
      }
    }
    pos += size;
  }
  // A regular (non-fragmented) AAC-in-MP4 file can be decoded directly.
  yield { start, end: bytes.byteLength, initEnd: start ? initEnd : 0 };
}

export async function decodeAudio({ audio, duration }, signal, report) {
  report('decoding', 0, '正在解码音频');
  const bytes = await audio.arrayBuffer();
  const context = new OfflineAudioContext(1, 1, RATE);
  const samples = [];
  let count = 0;
  for (const { start, end, initEnd } of parts(bytes)) {
    signal.throwIfAborted();
    const input = new Uint8Array(initEnd + end - start);
    input.set(new Uint8Array(bytes, 0, initEnd));
    input.set(new Uint8Array(bytes, start, end - start), initEnd);
    const decoded = await context.decodeAudioData(input.buffer);
    signal.throwIfAborted();
    const mono = decoded.getChannelData(0).slice();
    if (decoded.numberOfChannels === 2) {
      const right = decoded.getChannelData(1);
      for (let i = 0; i < mono.length; i++) mono[i] = (mono[i] + right[i]) * Math.SQRT1_2;
    }
    samples.push(mono);
    count += mono.length;
    if (end < bytes.byteLength) report('decoding', end / bytes.byteLength, '正在解码音频');
  }
  if (!count || Math.abs(count / RATE - duration) > 1) {
    throw Error('解码时长与原音轨不符，已停止以避免导出不完整的文字稿。');
  }
  report('decoding', 1, '音频解码完成');
  return samples;
}
