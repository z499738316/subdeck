/*
 * B3b Sub-Store 引擎客户端（每 app 实例注入 baseUrl，不使用旧模块单例）。
 * 不跟随重定向、响应体上限、固定安全错误文案；baseUrl/时钟/超时可注入。
 */
import { HttpError } from '../../infra/errors.js';
import { outboundFetch, trustedTarget } from '../../infra/outbound-http.js';

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const STATUS_MAP: Record<number, number> = { 400: 400, 404: 404, 409: 409, 413: 413, 422: 400 };

/** 上游 Sub-Store 返回的 JSON 记录；字段由调用方按白名单投影。 */
export type UpstreamRecord = { [key: string]: unknown };

export interface SubstoreRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeout?: number;
}

export interface SubstoreClient {
  configured: boolean;
  baseUrl: string;
  request(path: string, opts?: SubstoreRequestOptions): Promise<string>;
  requestJson(path: string, opts?: SubstoreRequestOptions, label?: string): Promise<UpstreamRecord>;
  parseList(path: string, label: string, timeout?: number): Promise<UpstreamRecord[]>;
  listSubscriptions(timeout?: number): Promise<UpstreamRecord[]>;
  listCollections(): Promise<UpstreamRecord[]>;
  subscriptionNames(timeout?: number): Promise<Set<string>>;
  collectionNames(): Promise<Set<string>>;
}

interface FetchResponse {
  status: number;
  ok: boolean;
  headers?: { get?: (name: string) => string | null };
  text(): Promise<string>;
  body?: { cancel(): Promise<void> } | null;
}

interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
  redirect: 'manual';
}

type FetchImpl = (input: URL, init: FetchInit) => Promise<FetchResponse>;

interface ClientContext {
  base: string;
  fetchImpl: FetchImpl;
  timeoutMs: number;
  maxResponseBytes: number;
}

interface SubstoreClientOptions {
  baseUrl?: string;
  fetchImpl?: FetchImpl;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

function trimBase(value: unknown): string {
  return String(value || '')
    .trim()
    .replace(/\/+$/, '');
}

function fixedStatusError(status: number): HttpError {
  const mapped = STATUS_MAP[status] || 502;
  if (mapped === 400)
    return new HttpError(400, '订阅引擎返回参数错误', { code: 'validation_failed' });
  if (mapped === 404) return new HttpError(404, '订阅引擎未找到目标', { code: 'not_found' });
  if (mapped === 409) return new HttpError(409, '订阅引擎状态冲突', { code: 'conflict' });
  if (mapped === 413) return new HttpError(413, '订阅引擎请求过大', { code: 'payload_too_large' });
  return new HttpError(502, '订阅引擎返回异常', { code: 'upstream_error' });
}

function parseEnvelope(text: string, label: string): UpstreamRecord {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(502, `${label}返回格式异常`, { code: 'upstream_error' });
  }
  if (!parsed || parsed.status !== 'success') {
    throw new HttpError(502, `${label}读取失败`, { code: 'upstream_error' });
  }
  return parsed.data;
}

async function requestWith(
  ctx: ClientContext,
  path: string,
  opts: SubstoreRequestOptions = {},
): Promise<string> {
  if (!ctx.base) throw new HttpError(503, '订阅引擎尚未启动', { code: 'unavailable' });
  const method = String(opts.method || 'GET').toUpperCase();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(opts.timeout) || ctx.timeoutMs);
  const headers: Record<string, string> = { Accept: 'application/json', ...(opts.headers || {}) };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  try {
    // 管理员配置的 Sub-Store 地址按既有口径视为受信（可为本机/局域网）：
    // 不做私网校验，但仍由统一传输单次解析并绑定连接。
    const target = trustedTarget(`${ctx.base}${path.startsWith('/') ? path : `/${path}`}`);
    const response = await ctx.fetchImpl(target, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: controller.signal,
      redirect: 'manual',
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw new HttpError(502, '订阅引擎返回异常', { code: 'upstream_error' });
    }
    const declared = Number(response.headers?.get?.('content-length') || 0);
    if (declared > ctx.maxResponseBytes) {
      await response.body?.cancel().catch(() => {});
      throw new HttpError(502, '订阅引擎返回内容过大', { code: 'upstream_error' });
    }
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > ctx.maxResponseBytes) {
      throw new HttpError(502, '订阅引擎返回内容过大', { code: 'upstream_error' });
    }
    if (!response.ok) throw fixedStatusError(response.status);
    return text;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    const error = err as { name?: unknown } | null | undefined;
    if (error?.name === 'AbortError') {
      throw new HttpError(504, '订阅引擎请求超时', { code: 'timeout' });
    }
    throw new HttpError(502, '无法连接订阅引擎', { code: 'upstream_error' });
  } finally {
    clearTimeout(timer);
  }
}

async function listNamed(
  ctx: ClientContext,
  path: string,
  label: string,
  timeout?: number,
): Promise<Set<string>> {
  const opts = timeout === undefined ? {} : { timeout };
  const data = parseEnvelope(await requestWith(ctx, path, opts), label);
  if (!Array.isArray(data)) {
    throw new HttpError(502, `${label}返回格式异常`, { code: 'upstream_error' });
  }
  return new Set(data.map((item) => String(item?.name || '').trim()).filter(Boolean));
}

export function createSubstoreClient(options: SubstoreClientOptions = {}): SubstoreClient {
  const ctx: ClientContext = {
    base: trimBase(options.baseUrl || process.env.SUBSTORE_API_URL || ''),
    fetchImpl: options.fetchImpl || outboundFetch,
    timeoutMs: Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS,
    maxResponseBytes: Number(options.maxResponseBytes) || MAX_RESPONSE_BYTES,
  };
  const request = (path: string, opts?: SubstoreRequestOptions): Promise<string> =>
    requestWith(ctx, path, opts);
  const requestJson = async (
    path: string,
    opts?: SubstoreRequestOptions,
    label = '订阅引擎',
  ): Promise<UpstreamRecord> => parseEnvelope(await requestWith(ctx, path, opts), label);
  const parseList = async (
    path: string,
    label: string,
    timeout?: number,
  ): Promise<UpstreamRecord[]> => {
    const opts = timeout === undefined ? {} : { timeout };
    const data = parseEnvelope(await requestWith(ctx, path, opts), label);
    if (!Array.isArray(data)) {
      throw new HttpError(502, `${label}返回格式异常`, { code: 'upstream_error' });
    }
    return data;
  };
  return {
    configured: Boolean(ctx.base),
    baseUrl: ctx.base,
    request,
    requestJson,
    parseList,
    listSubscriptions: (timeout?: number) => parseList('/api/subs', '订阅', timeout),
    listCollections: () => parseList('/api/collections', '组合订阅'),
    subscriptionNames: (timeout?: number) => listNamed(ctx, '/api/subs', '订阅', timeout),
    collectionNames: () => listNamed(ctx, '/api/collections', '组合订阅'),
  };
}
