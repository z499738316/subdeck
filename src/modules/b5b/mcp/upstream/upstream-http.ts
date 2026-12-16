/**
 * MCP 上游 HTTP 出站基础件（3.0-B5b）：错误类型、超时、逐跳安全校验与手动重定向跟随。
 *
 * 所有请求经注入的 deps.fetchImpl 发出；每跳重定向都重新 assertSafeTarget，
 * 跨源剥离与方法改写口径与 shared/redirect-headers 一致。
 */
import { buildRedirectRequest, isFollowableRedirect } from '../../../../shared/redirect-headers.js';
import { assertSafeUrl } from '../../../tvbox/core/index.js';
import { sanitizeUpstreamMessage } from '../text.js';
import { MCP_PROTOCOL_VERSION, MCP_REDIRECT_LIMIT } from './constants.js';

export { MCP_REDIRECT_LIMIT };

/** 上游响应头 seam（fetch 响应 headers.get）。 */
export interface UpstreamHeaders {
  get(name: string): string | null;
}

/** 上游响应体 reader（流式读取与取消）。 */
export interface UpstreamStreamReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): Promise<unknown>;
}

/** 上游响应体（可取消；读取上限由调用方控制）。 */
export interface UpstreamBody {
  getReader(): UpstreamStreamReader;
  cancel(): Promise<unknown>;
}

/** 注入 fetch 的响应形状（status/headers/body）。 */
export interface UpstreamResponse {
  status: number;
  headers: UpstreamHeaders;
  body?: UpstreamBody | null;
}

/** 注入 fetch 实现（组合根默认 outboundFetch；测试注入回环）。 */
export type FetchImpl = (url: unknown, init?: unknown) => Promise<UpstreamResponse>;

/** WebSocket 构造选项（固定连接 dispatcher，Node 内置 WebSocket 支持）。 */
export interface WebSocketInitOptions {
  dispatcher?: unknown;
  protocols?: string | string[];
  headers?: unknown;
}

/** WebSocket 构造器 seam（缺省回退 globalThis.WebSocket）。 */
export type WebSocketConstructor = new (
  url: string | URL,
  options?: WebSocketInitOptions | string | string[],
) => {
  readyState: number;
  addEventListener(event: string, listener: (event: { data?: unknown }) => void): void;
  send(data: string): void;
  close(): void;
};

/** 上游依赖（限额常量 + 注入 fetch/WebSocket/spawn/now/dataDir/dnsLookup）。 */
export interface UpstreamDeps {
  fetchImpl?: FetchImpl;
  WebSocketImpl?: WebSocketConstructor;
  spawnImpl?: unknown;
  now?: () => number;
  dataDir?: unknown;
  dnsLookup?: unknown;
  shutdownSignal?: AbortSignal | null;
  MCP_INIT_TIMEOUT_MS?: number;
  MCP_CALL_TIMEOUT_DEFAULT_MS?: number;
  MCP_CALL_TIMEOUT_MAX_MS?: number;
  MCP_UPSTREAM_BODY_LIMIT?: number;
  MCP_UPSTREAM_SSE_EVENT_LIMIT?: number;
  MCP_UPSTREAM_MAX_TOOLS?: number;
  MCP_STDIO_OUTPUT_LIMIT?: number;
  MCP_STDIO_MAX_CONCURRENCY?: number;
  MCP_STDIO_MAX_RESTARTS?: number;
  MCP_STDIO_RESTART_COOLDOWN_MS?: number;
  MCP_SSE_MAX_RECONNECTS?: number;
  MCP_SSE_RECONNECT_BACKOFF_MS?: number;
  MCP_SSE_ENDPOINT_WAIT_MS?: number;
  MCP_PROTOCOL_VERSION?: string;
  MCP_SERVER_VERSION?: string;
  [key: string]: unknown;
}

/** 工厂内部已解析依赖：公开输入经 resolveDeps 补齐默认值后传入（常量/时钟/实现必有）。 */
export interface ResolvedUpstreamDeps extends UpstreamDeps {
  fetchImpl: FetchImpl;
  WebSocketImpl: WebSocketConstructor;
  spawnImpl: unknown;
  now: () => number;
  MCP_INIT_TIMEOUT_MS: number;
  MCP_CALL_TIMEOUT_DEFAULT_MS: number;
  MCP_CALL_TIMEOUT_MAX_MS: number;
  MCP_UPSTREAM_BODY_LIMIT: number;
  MCP_UPSTREAM_SSE_EVENT_LIMIT: number;
  MCP_UPSTREAM_MAX_TOOLS: number;
  MCP_STDIO_OUTPUT_LIMIT: number;
  MCP_STDIO_MAX_CONCURRENCY: number;
  MCP_STDIO_MAX_RESTARTS: number;
  MCP_STDIO_RESTART_COOLDOWN_MS: number;
  MCP_SSE_MAX_RECONNECTS: number;
  MCP_SSE_RECONNECT_BACKOFF_MS: number;
  MCP_SSE_ENDPOINT_WAIT_MS: number;
  MCP_PROTOCOL_VERSION: string;
  MCP_SERVER_VERSION: string;
}

/** 统一 deadline 预算：单次操作共享同一截止时间与中止信号。 */
export interface DeadlineBudget {
  deadline: number;
  signal: AbortSignal;
}

/** 阶段预算：可独立清理的 child budget（无更短阶段上限时复用父预算，不叠加计时器）。 */
export interface StageBudget extends DeadlineBudget {
  controller: AbortController;
  done(): void;
}

/** 会话请求选项（retry 只在 http 传输使用）。 */
export interface SessionRequestOptions {
  timeoutMs?: number;
  retry?: boolean;
  budget?: DeadlineBudget;
}

/** 手动跟随重定向的请求选项。 */
export interface FetchUpstreamOptions {
  allowPrivate?: unknown;
  method: string;
  headers: { [key: string]: string };
  body?: unknown;
  signal?: AbortSignal;
  crossOrigin?: boolean;
}

export class UpstreamError extends Error {
  declare code: string;
  declare sessionExpired?: boolean;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'UpstreamError';
    this.code = code;
  }
}

export function sanitizeMessage(value: unknown) {
  // 与 lastError/网关错误共用同一脱敏实现，覆盖裸 host/IP、authorization/api_key 等形态。
  return sanitizeUpstreamMessage(value, 200);
}

export function toUpstreamError(raw: unknown, fallback = 'upstream_unavailable') {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 name/code/message。
  const err = raw as { name?: unknown; code?: unknown; message?: unknown } | null | undefined;
  if (err instanceof UpstreamError) return err;
  const aborted = err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
  return new UpstreamError(aborted ? 'upstream_timeout' : fallback, sanitizeMessage(err?.message));
}

export function isTimeout(raw: unknown) {
  // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 name/code。
  const err = raw as { name?: unknown; code?: unknown } | null | undefined;
  return err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || err?.code === 'ETIMEDOUT';
}

export function withTimeout(ms: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, ms));
  if (typeof timer.unref === 'function') timer.unref();
  return { controller, done: () => clearTimeout(timer) };
}

/** 依赖注入时钟（缺省 Date.now）。 */
export function budgetNow(deps: { now?: () => number } | null | undefined) {
  return typeof deps?.now === 'function' ? deps.now() : Date.now();
}

/** 相对统一 deadline 的剩余预算（毫秒）。 */
export function remainingBudget(deps: { now?: () => number } | null | undefined, deadline: number) {
  return deadline - budgetNow(deps);
}

/**
 * 创建阶段预算：截止时间取 min(now + timeoutMs, parent.deadline)。
 * - 父预算已覆盖该截止时间时不另起计时器（只监听父 signal，避免叠加独立 timer）；
 * - 需要更短阶段上限或独立调用时才创建自己的计时器，并在 done() 清理。
 */
export function createStageBudget(
  deps: { now?: () => number } | null | undefined,
  timeoutMs: number,
  parent?: DeadlineBudget | null,
): StageBudget {
  const now = budgetNow(deps);
  const requested = Number(timeoutMs);
  const safeTimeout = Number.isFinite(requested) && requested > 0 ? requested : 1000;
  const ownDeadline = now + Math.max(1, safeTimeout);
  const deadline = parent ? Math.min(ownDeadline, parent.deadline) : ownDeadline;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abort = () => {
    if (!controller.signal.aborted) controller.abort();
  };
  const onParentAbort = () => abort();
  if (parent) {
    if (parent.signal.aborted) abort();
    else parent.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const remaining = deadline - now;
  const needsTimer = !parent || deadline < parent.deadline;
  if (remaining <= 0) abort();
  else if (needsTimer) {
    timer = setTimeout(abort, Math.max(1, remaining));
    if (typeof timer.unref === 'function') timer.unref();
  }
  return {
    deadline,
    signal: controller.signal,
    controller,
    done() {
      if (timer) clearTimeout(timer);
      parent?.signal.removeEventListener('abort', onParentAbort);
    },
  };
}

/** 让 Promise 受统一截止信号约束；信号触发后立即以超时错误拒绝。 */
export function raceBudget<T>(
  signal: AbortSignal | undefined,
  promise: Promise<T>,
  onAbort: () => unknown = () => new UpstreamError('upstream_timeout', '上游调用超时'),
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(onAbort());
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const abort = () => {
      if (settled) return;
      settled = true;
      reject(onAbort());
    };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', abort);
        reject(err);
      },
    );
  });
}

export async function assertSafeTarget(
  url: string,
  {
    allowPrivate,
    protocols = ['http:', 'https:'],
    lookup,
  }: { allowPrivate?: unknown; protocols?: string[]; lookup?: unknown } = {},
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UpstreamError('upstream_unavailable', '上游 URL 不合法');
  }
  if (!protocols.includes(parsed.protocol)) {
    throw new UpstreamError('upstream_unavailable', '上游 URL 协议不支持');
  }
  if (parsed.username || parsed.password) {
    throw new UpstreamError('upstream_unavailable', '上游 URL 不允许包含账号密码');
  }
  const probe =
    parsed.protocol === 'ws:'
      ? `http://${parsed.host}${parsed.pathname}${parsed.search}`
      : parsed.protocol === 'wss:'
        ? `https://${parsed.host}${parsed.pathname}${parsed.search}`
        : parsed.toString();
  try {
    // 返回携带本次解析结果的 URL：HTTP/SSE 出站直接用它建立连接。
    const options: { allowPrivate: boolean; lookup?: unknown } = {
      allowPrivate: Boolean(allowPrivate),
    };
    if (typeof lookup === 'function') options.lookup = lookup;
    return await assertSafeUrl(probe, options);
  } catch {
    throw new UpstreamError('upstream_unavailable', '上游地址被安全策略拒绝');
  }
}

/** 跨源后允许保留的系统默认头（白名单的值来源；不含用户配置值）。 */
export function systemHeaders(protocolVersion: string = MCP_PROTOCOL_VERSION): {
  [key: string]: string;
} {
  return {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': protocolVersion,
  };
}

/** 等待 endpoint 的超时拒绝；预先标记已处理，事件流请求失败后 close() 不会产生未处理的拒绝。 */
export function endpointTimeout(signal: AbortSignal) {
  const promise = new Promise((_, reject) => {
    signal.addEventListener(
      'abort',
      () => reject(new UpstreamError('upstream_timeout', '等待上游 endpoint 事件超时')),
      { once: true },
    );
  });
  promise.catch((): null => null);
  return promise;
}

export async function discardBody(
  response: { body?: { cancel?: () => Promise<unknown> } | null } | null | undefined,
) {
  try {
    // base 在 response/body/cancel 缺失时在读取处抛 TypeError 并被本 catch 吞掉；?. 直接跳过，等价。
    await response?.body?.cancel?.();
  } catch {
    /* ignore */
  }
}

/**
 * 发出 MCP 上游 HTTP 请求并手动跟随重定向。
 *
 * - 只跟随 301/302/303/307/308；其他 3xx 或缺 Location 原样返回给调用方按非 2xx 处理。
 * - 最多跟随 MCP_REDIRECT_LIMIT 次：第 N 次重定向的响应可以成功；第 N+1 次重定向
 *   在发出前就报“上游重定向次数过多”，不会再发请求。
 * - 每一跳发出前做 assertSafeTarget；方法/body 按 fetch 规范改写；跨源后只带系统默认头，
 *   一旦剥离不再恢复（后续每跳基于当前头）。
 * - 返回 { response, crossOrigin }：crossOrigin 表示全程是否离开过 url 的源（含首跳本身跨源）。
 */
export async function fetchUpstream(
  deps: UpstreamDeps,
  url: string,
  { allowPrivate, method, headers, body, signal, crossOrigin = false }: FetchUpstreamOptions,
): Promise<{ response: UpstreamResponse; crossOrigin: boolean }> {
  const fetchImpl = deps?.fetchImpl;
  if (typeof fetchImpl !== 'function') {
    throw new UpstreamError('upstream_unavailable', '缺少上游 fetch 实现');
  }
  let request = { url, method, headers, body };
  let leftOrigin = crossOrigin;
  for (let redirects = 0; ; redirects += 1) {
    if (signal?.aborted) throw new UpstreamError('upstream_timeout', '上游连接超时');
    // 每一跳（含首跳与重连后的 POST）都在发出前独立校验并固定该跳地址：
    // 不依赖建会话时的一次校验，DNS 在长会话中变化也不会连到新地址。
    const target = await raceBudget(
      signal,
      assertSafeTarget(request.url, { allowPrivate, lookup: deps.dnsLookup }),
      () => new UpstreamError('upstream_timeout', '上游连接超时'),
    );
    const response = await raceBudget(
      signal,
      fetchImpl(target, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: 'manual',
        signal,
      }),
      () => new UpstreamError('upstream_timeout', '上游连接超时'),
    );
    if (!isFollowableRedirect(response.status)) return { response, crossOrigin: leftOrigin };
    const location = response.headers.get('location');
    if (!location) return { response, crossOrigin: leftOrigin };
    await discardBody(response);
    if (redirects >= MCP_REDIRECT_LIMIT) {
      throw new UpstreamError('upstream_protocol_error', '上游重定向次数过多');
    }
    let nextUrl: string;
    try {
      nextUrl = new URL(location, request.url).toString();
    } catch {
      throw new UpstreamError('upstream_unavailable', '上游 URL 不合法');
    }
    const next = buildRedirectRequest({
      status: response.status,
      fromUrl: request.url,
      toUrl: nextUrl,
      method: request.method,
      headers: request.headers,
      body: request.body,
      safeDefaults: systemHeaders(deps.MCP_PROTOCOL_VERSION),
    });
    if (next.crossOrigin) leftOrigin = true;
    request = { url: nextUrl, method: next.method, headers: next.headers, body: next.body };
  }
}
