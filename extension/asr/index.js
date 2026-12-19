import { downloadAudio } from './audio.js';
import { decodeAudio } from './decode.js';

const cancelled = () => new DOMException('语音识别已取消。', 'AbortError');

function invoke(worker, request, signal, report) {
  signal.throwIfAborted();
  let stop;
  return new Promise((resolve, reject) => {
    stop = () => reject(cancelled());
    signal.addEventListener('abort', stop, { once: true });
    worker.onerror = e => reject(Error('无法运行语音识别 Worker。' + e.message));
    worker.onmessageerror = () => reject(Error('无法读取语音识别结果。'));
    worker.onmessage = ({ data }) => {
      if (data.error) reject(Error(data.error));
      else if (data.stage) {
        try { report(data.stage, data.progress, data.message); }
        catch (error) { reject(error); }
      } else resolve(data);
    };
    worker.postMessage(request, request.samples?.map(s => s.buffer) ?? []);
  }).finally(() => {
    signal.removeEventListener('abort', stop);
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
  });
}

/**
 * Transcribe a Bilibili part from an extension page, including an offscreen document.
 * The caller owns job scheduling. No tab, side panel or running player is required.
 */
export async function transcribeVideo(video, { onProgress, signal } = {}) {
  if (signal?.aborted) throw cancelled();
  if (!/^BV[0-9A-Za-z]{10}$/.test(video?.bvid) || !Number.isSafeInteger(video.cid) || video.cid < 1) {
    throw Error('缺少有效的 B 站视频 BV 号或分 P 的 cid。');
  }
  if (typeof document === 'undefined' || typeof Worker === 'undefined' || typeof OfflineAudioContext === 'undefined') {
    throw Error('请从支持 DOM、Web Worker 和 Web Audio 的 Chrome 扩展页面调用语音识别。');
  }

  const controller = new AbortController();
  const job = controller.signal;
  const stop = () => controller.abort(cancelled());
  const report = (stage, progress, message) => {
    job.throwIfAborted();
    onProgress?.({ stage, progress, message });
    job.throwIfAborted();
  };
  let worker;
  signal?.addEventListener('abort', stop, { once: true });
  try {
    let input = await downloadAudio(video, job, report);
    report('loading_model', 0, '正在加载 Whisper 英文模型');
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    await invoke(worker, { load: true }, job, report);
    report('loading_model', 1, '模型加载完成');
    const samples = await decodeAudio(input, job, report);
    input = null;
    const { segments } = await invoke(worker, { samples }, job, report);
    report('completed', 1, '语音识别完成');
    return { source: 'whisper', language: 'en', segments };
  } catch (error) {
    if (signal?.aborted) throw cancelled();
    if (error?.name === 'TimeoutError') throw Error('获取音轨超时，请稍后重试。');
    if (error?.name === 'EncodingError') throw Error('Chrome 无法解码此 AAC 音轨。');
    if (error instanceof TypeError && error.message === 'Failed to fetch') {
      throw Error('无法连接 B 站，请检查网络和扩展的主机权限。');
    }
    if (error instanceof SyntaxError) throw Error('B 站音轨接口未返回有效数据。');
    throw error instanceof Error ? error : Error(String(error));
  } finally {
    signal?.removeEventListener('abort', stop);
    controller.abort();
    worker?.terminate();
  }
}
