import { SubtitleError } from './subtitles.js';

export const NATIVE_HOST = 'com.ai_podcast.harness';
const RESPONSE_TIMEOUT_MS = 10 * 60 * 1000;

// v0.1. Only send the agreed fields. Never forward the browser tab or API responses.
export function buildRequest({ bvid, title, duration, subtitles }) {
  return {
    action: 'summarize',
    video: { bvid, title, duration },
    segments: subtitles.map(({ id, start, end, text }) => ({ id, start, end, text })),
  };
}

export function readSummary(reply, segments) {
  const invalid = new SubtitleError('BAD_RESPONSE', '本地程序返回的总结格式不符合 v0.1 约定。');
  if (reply?.success === false && typeof reply.error === 'string' && reply.error.trim()) {
    throw new SubtitleError('HARNESS_ERROR', reply.error);
  }
  if (reply?.success !== true || typeof reply.core_idea !== 'string' ||
      !Array.isArray(reply.sections) || typeof reply.session_id !== 'string') throw invalid;

  const byId = new Map(segments.map(segment => [segment.id, segment]));
  const sections = reply.sections.map(section => {
    if (typeof section?.title !== 'string' || typeof section.content !== 'string' ||
        !Array.isArray(section.references)) throw invalid;
    const references = section.references.map(ref => {
      if (!Number.isSafeInteger(ref?.segment_id) || typeof ref.description !== 'string') throw invalid;
      // Resolve only against the submitted subtitles, never a time supplied by the host.
      return { description: ref.description, segment: byId.get(ref.segment_id) };
    });
    return { title: section.title, content: section.content, references };
  });
  return { coreIdea: reply.core_idea, sections, sessionId: reply.session_id };
}

function nativeError(error) {
  if (/not found|not registered/i.test(error?.message)) {
    return new SubtitleError('HOST_MISSING', '未找到本机 Harness，请确认已安装并注册 ' + NATIVE_HOST + '。');
  }
  if (/forbidden|not allowed/i.test(error?.message)) {
    return new SubtitleError('HOST_FORBIDDEN', 'Harness 未授权当前扩展，请核对本机配置中的扩展 ID。');
  }
  return new SubtitleError('HOST_FAILURE', '与本机 Harness 通信失败，请检查本地程序是否能正常启动和返回 JSON。');
}

export async function summarize(video) {
  const request = buildRequest(video);
  let timer;
  let reply;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new SubtitleError('HOST_TIMEOUT', '等待总结超时，请稍后重试。'));
      }, RESPONSE_TIMEOUT_MS);
    });
    reply = await Promise.race([chrome.runtime.sendNativeMessage(NATIVE_HOST, request), timeout]);
  } catch (error) {
    throw error instanceof SubtitleError ? error : nativeError(error);
  } finally {
    clearTimeout(timer);
  }
  return readSummary(reply, request.segments);
}
