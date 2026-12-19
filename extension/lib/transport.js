import { SubtitleError } from './subtitles.js';

// Chrome copies this function into the tab's isolated world. Keep it self-contained.
// Never return raw exceptions (they can contain temporary CDN URLs).
export async function fetchJson(url, signal) {
  const isApi = new URL(url).origin === 'https://api.bilibili.com';
  try {
    const timeout = AbortSignal.timeout(15000);
    const response = await fetch(url, {
      credentials: isApi ? 'include' : 'omit',
      referrerPolicy: isApi ? 'origin' : 'no-referrer',
      cache: 'no-store',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) return { status: response.status };
    return { json: await response.json() };
  } catch (error) {
    signal?.throwIfAborted();
    if (error.name === 'TimeoutError') return { failure: 'TIMEOUT' };
    if (error.name === 'SyntaxError') return { failure: 'BAD_JSON' };
    return { failure: 'NETWORK' };
  }
}

function apiFailure(code, stage) {
  if (code === -101) return new SubtitleError('LOGIN_REQUIRED', 'B 站要求登录。请在当前浏览器登录后刷新视频页再试。');
  if ([-412, -352, -509, -799].includes(code)) {
    return new SubtitleError('RATE_LIMIT', `B 站暂时限制了请求（${code}），请稍后再试。`);
  }
  if ([-404, -62002].includes(code)) return new SubtitleError('NOT_FOUND', '视频不存在、已删除或当前不可见。');
  if ([-403, -10403, -62004].includes(code)) return new SubtitleError('DENIED', 'B 站拒绝访问，请检查当前账号的观看权限。');
  return new SubtitleError('API_ERROR', `${stage}失败，B 站返回错误码 ${code}。`);
}

export async function readJson(request, url, stage) {
  const { status, failure, json } = await request(url);
  if (status === 401) throw apiFailure(-101, stage);
  if (status === 412 || status === 429) {
    throw new SubtitleError('RATE_LIMIT', `B 站暂时限制了请求（HTTP ${status}），请稍后再试。`);
  }
  if (status === 403) throw new SubtitleError('DENIED', `${stage}被拒绝（403）。请确认观看权限或刷新页面后重试。`);
  if (status) throw new SubtitleError('HTTP_ERROR', `${stage}失败（HTTP ${status}）。请刷新页面后重试。`);
  if (failure === 'TIMEOUT') throw new SubtitleError(failure, `${stage}超时，请检查网络后重试。`);
  if (failure === 'NETWORK') throw new SubtitleError(failure, `${stage}失败，请检查网络或浏览器的跨域请求限制。`);
  if (!json || typeof json !== 'object') throw new SubtitleError('BAD_JSON', `${stage}未返回有效的 JSON。`);
  return json;
}

export async function api(request, path, params, stage) {
  const url = `https://api.bilibili.com/x/${path}?${new URLSearchParams(params)}`;
  const { code, data } = await readJson(request, url, stage);
  if (Number.isInteger(code) && code !== 0) throw apiFailure(code, stage);
  if (code !== 0 || !data || typeof data !== 'object') {
    throw new SubtitleError('API_FORMAT', `${stage}的响应格式异常，请检查 B 站接口是否发生变化。`);
  }
  if (data.need_login_subtitle || data.subtitle?.need_login_subtitle) throw apiFailure(-101, stage);
  return data;
}
