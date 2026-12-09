import { HttpError } from '../../infra/errors.js';
import { outboundFetch } from '../../infra/outbound-http.js';
import { isFollowableRedirect, stripCrossOriginHeaders } from '../../shared/redirect-headers.js';
import {
  TVBOX_FETCH_TIMEOUT_MS,
  TVBOX_MAX_BYTES,
  assertSafeUrl as defaultAssertSafeUrl,
  fetchRemoteText as defaultFetchRemoteText,
} from '../tvbox/core/index.js';
import { readResponseBuffer } from './read-limited.js';

/*
 * AI 工具外部 HTTP / URL 校验注入端口（P5）。
 *
 * 生产默认与重构前行为一致：URL 校验用 tvbox.assertSafeUrl，HTTP 用统一出站
 * 传输（src/infra/outbound-http.js，undici + 固定已校验地址）；不再读取全局 fetch。
 * 3.0 组合根注入 fetch/signal 后，所有工具调用（含 fetchRemoteText 包装）都走注入
 * 端口；测试装配只允许替换本对象，不读取 NODE_ENV，也不放宽 ai.allowPrivate。
 */

const MAX_REDIRECTS = 4;

async function readLimited(response, maxBytes) {
  const { buffer } = await readResponseBuffer(response, {
    maxBytes,
    hardLimitBytes: maxBytes,
  });
  return buffer;
}

function combineSignal(init, signal) {
  if (!signal) return init;
  const existing = init?.signal;
  if (!existing) return { ...init, signal };
  const combined =
    typeof AbortSignal.any === 'function' ? AbortSignal.any([existing, signal]) : signal;
  return { ...init, signal: combined };
}

async function fetchOnce(current, remaining, userAgent, headers, io) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  try {
    const response = await io.fetch(current, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': userAgent,
        accept: 'application/json,text/plain,*/*',
        ...headers,
      },
      signal: controller.signal,
    });
    return { response, cleanup: () => clearTimeout(timer) };
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') throw new HttpError(502, '源请求超时');
    throw new HttpError(502, `源请求失败：${err?.message || '网络错误'}`);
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
    const { response, cleanup } = await fetchOnce(
      current,
      remaining,
      userAgent,
      requestHeaders,
      io,
    );
    try {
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

      // timer 仍覆盖正文读取：上游返回响应头后停住/慢速滴流也会被 abort。
      return await readRemoteText(response, current, limit);
    } catch (err) {
      if (err && err.name === 'AbortError') throw new HttpError(502, '源请求超时');
      throw err;
    } finally {
      cleanup();
    }
  }

  throw new HttpError(502, '源重定向次数过多');
}

export function createToolIo(overrides = {}) {
  const injectedSignal = overrides.signal || null;
  const fetchImpl = typeof overrides.fetch === 'function' ? overrides.fetch : outboundFetch;
  const io = {
    assertSafeUrl: defaultAssertSafeUrl,
    fetch: (url, init) => fetchImpl(url, combineSignal(init, injectedSignal)),
    signal: injectedSignal,
    fetchRemoteText: null,
  };
  if (typeof overrides.assertSafeUrl === 'function') io.assertSafeUrl = overrides.assertSafeUrl;
  const injected =
    typeof overrides.assertSafeUrl === 'function' || typeof overrides.fetch === 'function';
  if (typeof overrides.fetchRemoteText === 'function') {
    io.fetchRemoteText = overrides.fetchRemoteText;
  } else if (injected) {
    // 注入 fetch 时用同一校验器 + fetch 组装远程文本读取（生产默认仍走 tvbox 实现）。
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
