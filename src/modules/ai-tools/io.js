import { HttpError } from '../../errors.js';
import { isFollowableRedirect, stripCrossOriginHeaders } from '../../shared/redirect-headers.js';
import {
  TVBOX_FETCH_TIMEOUT_MS,
  TVBOX_MAX_BYTES,
  assertSafeUrl as defaultAssertSafeUrl,
  fetchRemoteText as defaultFetchRemoteText,
} from '../../tvbox.js';

/*
 * AI 工具外部 HTTP / URL 校验注入端口（P5）。
 *
 * 生产默认与重构前完全一致：URL 校验用 tvbox.assertSafeUrl，HTTP 用全局 fetch。
 * 测试装配只允许替换本对象，注入精确回环 stub origin 的校验器与 fetch；
 * 不读取 NODE_ENV，也不放宽 ai.allowPrivate 等生产开关。
 */

const MAX_REDIRECTS = 4;

async function readLimited(response, maxBytes) {
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBytes) {
    throw new HttpError(502, `源内容超过 ${Math.round(maxBytes / 1024 / 1024)} MB`);
  }
  return buffer;
}

async function fetchOnce(current, remaining, userAgent, headers, io) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  try {
    return await io.fetch(current.href, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': userAgent,
        accept: 'application/json,text/plain,*/*',
        ...headers,
      },
      signal: controller.signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw new HttpError(502, '源请求超时');
    throw new HttpError(502, `源请求失败：${err?.message || '网络错误'}`);
  } finally {
    clearTimeout(timer);
  }
}

function readRemoteText(response, current, limit) {
  return readLimited(response, limit).then((buffer) => ({
    text: buffer.toString('utf8'),
    bytes: buffer.length,
    finalUrl: current.href,
    contentType: response.headers.get('content-type') || '',
  }));
}

async function fetchRemoteTextWithIo(url, options, io) {
  let requestHeaders = { ...(options.headers || {}) };
  const userAgent = options.userAgent || 'Sub-Deck TVBoxAggregate';
  const limit =
    Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.round(options.maxBytes)
      : TVBOX_MAX_BYTES;
  const timeout =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.round(options.timeoutMs)
      : TVBOX_FETCH_TIMEOUT_MS;
  const deadline = Date.now() + timeout;
  let current = await io.assertSafeUrl(url);

  for (let attempt = 0; attempt <= MAX_REDIRECTS; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new HttpError(502, '源请求超时');
    const response = await fetchOnce(current, remaining, userAgent, requestHeaders, io);

    if (isFollowableRedirect(response.status)) {
      if (response.body) await response.body.cancel().catch(() => {});
      const location = response.headers.get('location');
      if (!location) throw new HttpError(502, '源返回了无效重定向');
      if (attempt >= MAX_REDIRECTS) throw new HttpError(502, '源重定向次数过多');
      const next = await io.assertSafeUrl(new URL(location, current).href);
      requestHeaders = stripCrossOriginHeaders(current, next, requestHeaders);
      current = next;
      continue;
    }

    if (!response.ok) {
      if (response.body) await response.body.cancel().catch(() => {});
      throw new HttpError(502, `源返回 HTTP ${response.status}`);
    }

    return readRemoteText(response, current, limit);
  }

  throw new HttpError(502, '源重定向次数过多');
}

export function createToolIo(overrides = {}) {
  const io = {
    assertSafeUrl: defaultAssertSafeUrl,
    fetch: (...args) => globalThis.fetch(...args),
    fetchRemoteText: null,
  };
  if (typeof overrides.assertSafeUrl === 'function') io.assertSafeUrl = overrides.assertSafeUrl;
  if (typeof overrides.fetch === 'function') io.fetch = overrides.fetch;
  const injected =
    typeof overrides.assertSafeUrl === 'function' || typeof overrides.fetch === 'function';
  if (typeof overrides.fetchRemoteText === 'function') {
    io.fetchRemoteText = overrides.fetchRemoteText;
  } else if (injected) {
    // 仅测试装配会走到这里：用注入的校验器 + fetch 组装同样的远程文本读取。
    io.fetchRemoteText = (url, options = {}) => fetchRemoteTextWithIo(url, options, io);
  } else {
    // 生产默认路径不额外包装，保持重构前 tvbox.fetchRemoteText 的行为。
    io.fetchRemoteText = (url, options = {}) => defaultFetchRemoteText(url, options);
  }
  return io;
}

const DEFAULT_TOOL_IO = createToolIo();

/** handler 第二参数 ctx 未注入 io 时退回生产默认实现。 */
export function resolveToolIo(ctx) {
  return ctx?.io || DEFAULT_TOOL_IO;
}
