import { HttpError } from '../../infra/errors.js';
import { outboundFetch } from '../../infra/outbound-http.js';
import { isFollowableRedirect, stripCrossOriginHeaders } from '../../shared/redirect-headers.js';
import {
  TVBOX_FETCH_TIMEOUT_MS,
  TVBOX_MAX_BYTES,
  assertSafeUrl as defaultAssertSafeUrl,
  fetchRemoteText as defaultFetchRemoteText,
} from '../tvbox/core/index.js';
import { isToolTimeoutError, readResponseBuffer, toolTimeoutError } from './read-limited.js';

/*
 * AI 工具外部 HTTP / URL 校验注入端口（P5）。
 *
 * 生产默认与重构前行为一致：URL 校验用 tvbox.assertSafeUrl，HTTP 用统一出站
 * 传输（src/infra/outbound-http.js，固定已校验地址）；不再读取全局 fetch。
 * 3.0 组合根注入 fetch/signal 后，所有工具调用（含 fetchRemoteText 包装）都走注入
 * 端口；测试装配只允许替换本对象，不读取 NODE_ENV，也不放宽 ai.allowPrivate。
 */

/** URL 校验端口：tvbox/测试注入的实现都返回（或异步返回）本次解析后的 URL。 */
type SafeUrlFn = (
  value: string,
  options?: { allowPrivate?: boolean; lookup?: unknown },
) => URL | Promise<URL>;

/** 出站请求 init 视图：本模块按需构造字段，缺省项由传输实现补齐。 */
type ToolRequestInit = {
  method?: string;
  redirect?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

/** 单跳响应体视图（read-limited 同形）。 */
type FetchBody = {
  getReader: () => {
    read: () => Promise<{ done: boolean; value: Uint8Array }>;
    cancel: () => Promise<unknown>;
    releaseLock?: () => void;
  };
  cancel: () => Promise<unknown>;
};

/** 单跳响应视图：注入 fetch/生产 outboundFetch 运行期均返回该形状。 */
type FetchResponse = {
  status: number;
  ok: boolean;
  headers: { get: (name: string) => string | null };
  body: FetchBody | null;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

/** 注入 fetch 端口：返回形态由编译器不校验的传输实现决定，使用处按 FetchResponse 收窄。 */
type ToolFetch = (input: unknown, init?: ToolRequestInit) => unknown;

/** fetchRemoteText 选项视图。 */
type RemoteTextOptions = {
  headers?: unknown;
  userAgent?: unknown;
  maxBytes?: unknown;
  timeoutMs?: unknown;
};

/** fetchRemoteText 结果（与 tvbox fetchRemoteText 逐字段一致）。 */
type RemoteTextResult = {
  text: string;
  bytes: number;
  finalUrl: string;
  contentType: string;
};

/** 工具 IO 端口：键集合/键序与 base 一致。 */
type ToolIo = {
  assertSafeUrl: SafeUrlFn;
  fetch: ToolFetch;
  signal: AbortSignal | null;
  fetchRemoteText: (url: string, options?: RemoteTextOptions) => Promise<RemoteTextResult>;
  timeoutMs?: number;
};

/** 远程文本读取实际使用的传输面（不依赖 fetchRemoteText 自身，避免自引用空值）。 */
type IoTransport = {
  assertSafeUrl: SafeUrlFn;
  fetch: ToolFetch;
};

/** createToolIo 覆盖项视图：只接受函数/信号，其余字段忽略（与 base 判定一致）。 */
type ToolIoOverrides = {
  signal?: AbortSignal | null;
  fetch?: ToolFetch;
  assertSafeUrl?: SafeUrlFn;
  fetchRemoteText?: (url: string, options?: RemoteTextOptions) => Promise<RemoteTextResult>;
  timeoutMs?: unknown;
};

const MAX_REDIRECTS = 4;

/** 异常对象边界：只按既有 name 判定 abort（catch 变量为 unknown）。 */
function isAbortError(err: unknown) {
  return (err as { name?: unknown } | null | undefined)?.name === 'AbortError';
}

async function readLimited(response: FetchResponse, maxBytes: number, deadlineAt?: number) {
  const { buffer } = await readResponseBuffer(response, {
    maxBytes,
    hardLimitBytes: maxBytes,
    deadlineAt,
  });
  return buffer;
}

function isTimeoutLike(err: unknown) {
  return (
    isToolTimeoutError(err) ||
    isAbortError(err) ||
    (err instanceof HttpError && /超时/.test(err.message))
  );
}

function combineSignal(init: ToolRequestInit | undefined, signal: AbortSignal | null) {
  if (!signal) return init;
  const existing = init?.signal;
  if (!existing) return { ...init, signal };
  const combined =
    typeof AbortSignal.any === 'function' ? AbortSignal.any([existing, signal]) : signal;
  return { ...init, signal: combined };
}

async function fetchOnce(
  current: URL,
  remaining: number,
  userAgent: string,
  headers: Record<string, string>,
  io: IoTransport,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  timer.unref?.();
  try {
    // 边界：注入 fetch / outboundFetch 的返回形态由传输实现决定（base 同样直接读取）。
    const response = (await io.fetch(current, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': userAgent,
        accept: 'application/json,text/plain,*/*',
        ...headers,
      },
      signal: controller.signal,
    })) as FetchResponse;
    return {
      response,
      cleanup: () => clearTimeout(timer),
      abort: () => controller.abort(),
    };
  } catch (err) {
    clearTimeout(timer);
    if (isTimeoutLike(err)) throw toolTimeoutError();
    // 对外固定文案：不拼接底层异常 message（可能含目标 host/IP/上游正文）。
    throw new HttpError(502, '源请求失败');
  }
}

function readRemoteText(response: FetchResponse, current: URL, limit: number, deadlineAt: number) {
  return readLimited(response, limit, deadlineAt).then((buffer) => ({
    text: buffer.toString('utf8'),
    bytes: buffer.length,
    finalUrl: current.href,
    contentType: response.headers.get('content-type') || '',
  }));
}

function resolveRemoteTextOptions(options: RemoteTextOptions) {
  // 边界：字段由调用方注入，maxBytes/timeoutMs 先按 isFinite/正数判定再取整（base 原表达式）。
  const rawMaxBytes = options.maxBytes as number;
  const rawTimeoutMs = options.timeoutMs as number;
  return {
    requestHeaders: { ...((options.headers as Record<string, string>) || {}) },
    userAgent: (options.userAgent as string) || 'Sub-Deck TVBoxAggregate',
    limit:
      Number.isFinite(rawMaxBytes) && rawMaxBytes > 0 ? Math.round(rawMaxBytes) : TVBOX_MAX_BYTES,
    timeout:
      Number.isFinite(rawTimeoutMs) && rawTimeoutMs > 0
        ? Math.round(rawTimeoutMs)
        : TVBOX_FETCH_TIMEOUT_MS,
  };
}

async function fetchRemoteTextWithIo(
  url: string,
  options: RemoteTextOptions,
  io: IoTransport,
): Promise<RemoteTextResult> {
  const resolved = resolveRemoteTextOptions(options);
  let requestHeaders = resolved.requestHeaders;
  const { userAgent, limit } = resolved;
  const deadline = Date.now() + resolved.timeout;
  let current = await io.assertSafeUrl(url);

  for (let attempt = 0; attempt <= MAX_REDIRECTS; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw toolTimeoutError();
    const { response, cleanup, abort } = await fetchOnce(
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

      // timer 与 readResponseBuffer 的 deadline 均覆盖正文读取。
      return await readRemoteText(response, current, limit, deadline);
    } catch (err) {
      abort();
      if (isTimeoutLike(err)) throw toolTimeoutError();
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, '源请求失败');
    } finally {
      cleanup();
    }
  }

  throw new HttpError(502, '源重定向次数过多');
}

export function createToolIo(overrides: unknown = {}): ToolIo {
  const options = overrides as ToolIoOverrides;
  const injectedSignal = options.signal || null;
  const fetchImpl = typeof options.fetch === 'function' ? options.fetch : outboundFetch;
  const io: {
    assertSafeUrl: SafeUrlFn;
    fetch: ToolFetch;
    signal: AbortSignal | null;
    fetchRemoteText: ToolIo['fetchRemoteText'] | null;
    timeoutMs?: number;
  } = {
    assertSafeUrl: defaultAssertSafeUrl,
    fetch: (url, init) => fetchImpl(url, combineSignal(init, injectedSignal)),
    signal: injectedSignal,
    fetchRemoteText: null,
  };
  if (typeof options.assertSafeUrl === 'function') io.assertSafeUrl = options.assertSafeUrl;
  const injectedTimeout = Number(options.timeoutMs);
  if (Number.isFinite(injectedTimeout) && injectedTimeout > 0) {
    io.timeoutMs = Math.round(injectedTimeout);
  }
  const injected =
    typeof options.assertSafeUrl === 'function' || typeof options.fetch === 'function';
  if (typeof options.fetchRemoteText === 'function') {
    io.fetchRemoteText = options.fetchRemoteText;
  } else if (injected) {
    // 注入 fetch 时用同一校验器 + fetch 组装远程文本读取（生产默认仍走 tvbox 实现）。
    io.fetchRemoteText = (url, options = {}) => fetchRemoteTextWithIo(url, options, io);
  } else {
    // 生产默认路径复用 tvbox.fetchRemoteText；仅把超时统一为固定工具超时错误。
    // 边界：tvbox 实现为 JS（checkJs:false），运行期返回同一对象；其内部失败路径会抛错。
    io.fetchRemoteText = async (url, options = {}) => {
      try {
        return (await defaultFetchRemoteText(
          url,
          options as Parameters<typeof defaultFetchRemoteText>[1],
        )) as RemoteTextResult;
      } catch (err) {
        if (isTimeoutLike(err)) throw toolTimeoutError();
        throw err;
      }
    };
  }
  // 边界：三个分支都会为 fetchRemoteText 赋值（base 同样以 null 起手后必然覆盖）。
  return io as ToolIo;
}

const DEFAULT_TOOL_IO = createToolIo();

/** handler 第二参数 ctx 未注入 io 时退回生产默认实现。 */
export function resolveToolIo(ctx: { io?: ToolIo | null } | null | undefined): ToolIo {
  return ctx?.io || DEFAULT_TOOL_IO;
}
