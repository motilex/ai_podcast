// Copied only into the temporary Chrome smoke profile. No real audio or model.
export async function transcribeVideo(video, { onProgress, signal }) {
  const test = globalThis.asrTest ??= { calls: 0, cancelled: 0 };
  test.video = video;
  test.calls++;
  onProgress({ stage: 'downloading', progress: null, message: '模拟下载' });
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => {
      test.cancelled++;
      reject(new DOMException('cancel', 'AbortError'));
    }, { once: true });
    test.progress = () => onProgress({ stage: 'transcribing', progress: 0.45, message: '模拟转写' });
    test.finish = () => {
      onProgress({ stage: 'completed', progress: 1 });
      resolve({
        source: 'whisper', language: 'en',
        segments: [
          { id: 1, start: 0.5, end: 2.1, text: 'Test only.' },
          { id: 2, start: 7.25, end: 9, text: '  ASR fixture.\n' },
        ],
      });
    };
  });
}
