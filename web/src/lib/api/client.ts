import { ApiError } from '../errors';
import { API_OPERATIONS, type ApiOperationId } from '../contracts/generated';

type PathValue = string | number;
type QueryScalar = string | number | boolean;
export type QueryValue = QueryScalar | null | undefined | QueryScalar[];

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  params?: Record<string, PathValue>;
  query?: Record<string, QueryValue>;
  body?: unknown;
  signal?: AbortSignal;
  /** If-Match：实体 revision 对应的 ETag。 */
  ifMatch?: string;
  /** 覆盖默认超时（毫秒）。JSON 默认 30s，文件默认 120s。 */
  timeoutMs?: number;
  /** auth 三端点不触发全局 401 跳转。 */
  skipAuthHandler?: boolean;
}

export interface FileResult {
  blob: Blob;
  filename: string;
  /** 导出元数据：X-Export-Rows / X-Export-Truncated（非导出下载为 undefined）。 */
  meta?: { rows: number; truncated: boolean };
}

const DEFAULT_TIMEOUT_MS = 30_000;
const FILE_TIMEOUT_MS = 120_000;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝控制字符

let unauthorizedHandler: (() => void) | null = null;
let csrfToken = '';
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

/** 管理 API 基址：`BASE_URL` 去尾斜杠 + 版本前缀（站点根路径）。不嗅探 pathname。 */
export function apiBase(): string {
  return `${import.meta.env.BASE_URL.replace(/\/+$/, '')}/api/v1`;
}

function encodePathValue(value: PathValue): string {
  const text = String(value);
  if (!text || text === '.' || text === '..' || CONTROL_CHARS.test(text) || /[/\\]/.test(text)) {
    throw new ApiError({ message: '请求路径参数无效', status: 0, code: 'invalid_path_param' });
  }
  return encodeURIComponent(text);
}

/** 契约内路径（含版本前缀）；路径参数只允许单段且自动编码。 */
export function apiPath(op: ApiOperationId, params: Record<string, PathValue> = {}): string {
  const template = API_OPERATIONS[op].path;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (_, key: string) => {
    if (!(key in params)) {
      throw new ApiError({ message: `缺少路径参数 ${key}`, status: 0, code: 'invalid_path_param' });
    }
    return encodePathValue(params[key]);
  });
}

function versionPrefix(): string {
  const sample = API_OPERATIONS.authMe.path;
  const scoped = sample.indexOf('/auth');
  return scoped > 0 ? sample.slice(0, scoped) : sample;
}

function basePrefix(): string {
  const base = apiBase();
  return base.slice(0, Math.max(0, base.length - versionPrefix().length));
}

export function apiUrl(op: ApiOperationId, params: Record<string, PathValue> = {}): string {
  return `${basePrefix()}${apiPath(op, params)}`;
}

function appendQuery(url: string, query: Record<string, QueryValue> = {}): string {
  const search = new URLSearchParams();
  const keys = Object.keys(query).sort();
  for (const key of keys) {
    const value = query[key];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item === undefined || item === null) continue;
        search.append(key, String(item));
      }
      continue;
    }
    // 严格序列化：布尔只发 true/false，数字原样，空串保留交给后端校验。
    search.append(key, typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value));
  }
  const text = search.toString();
  return text ? `${url}?${text}` : url;
}

function resolveIfMatch(ifMatch: RequestOptions['ifMatch']): string | null {
  return typeof ifMatch === 'string' && ifMatch ? ifMatch : null;
}

function retryAfterSeconds(response: Response): number {
  const raw = response.headers.get('retry-after');
  if (!raw) return 0;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.trunc(seconds);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readErrorBody(data: unknown, status: number): ApiError {
  const envelope = isRecord(data) && isRecord(data.error) ? data.error : null;
  const message =
    envelope && typeof envelope.message === 'string' && envelope.message
      ? envelope.message
      : status === 401
        ? '登录已失效，请重新登录'
        : `请求失败（${status}）`;
  const code = envelope && typeof envelope.code === 'string' ? envelope.code : '';
  // 3.0 契约只认 envelope.requestId；旧 request_id 别名不再接受。
  const requestId = envelope && typeof envelope.requestId === 'string' ? envelope.requestId : '';
  const rawFields = envelope && Array.isArray(envelope.fieldErrors) ? envelope.fieldErrors : [];
  const fieldErrors = rawFields
    .filter((item): item is Record<string, unknown> => isRecord(item))
    .map((item) => ({
      path: String(item.path ?? ''),
      message: String(item.message ?? ''),
    }))
    .filter((item) => item.path || item.message);
  return new ApiError({
    message,
    status,
    code,
    data,
    fieldErrors,
    requestId,
    details: envelope?.details,
  });
}

function handleUnauthorized(status: number, options: RequestOptions): void {
  if (status !== 401 || options.skipAuthHandler) return;
  unauthorizedHandler?.();
}

async function readBody(response: Response): Promise<unknown> {
  if (response.status === 204 || response.status === 205) return undefined;
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return response.text().catch(() => '');
  }
  return response.json().catch(() => null);
}

interface SendResult {
  response: Response;
  controller: AbortController | null;
  cleanup: () => void;
}

async function send(url: string, init: RequestInit, options: RequestOptions): Promise<SendResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  const onAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  }
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }
  const cleanup = () => {
    if (timer) clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onAbort);
  };
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    return { response, controller, cleanup };
  } catch (error) {
    cleanup();
    if (timedOut) {
      throw new ApiError({ message: '请求超时，请稍后重试', status: 408, code: 'timeout' });
    }
    if (isRecord(error) && error.name === 'AbortError') {
      throw new ApiError({ message: '请求已取消', status: 0, code: 'aborted' });
    }
    throw new ApiError({
      message: '网络连接失败，请检查服务是否正常运行',
      status: 0,
      code: 'network_error',
    });
  }
}

function buildInit(options: RequestOptions, body: string | undefined): RequestInit {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  const method = options.method || 'GET';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (WRITE_METHODS.has(method.toUpperCase()) && csrfToken) {
    headers['x-csrf-token'] = csrfToken;
  }
  const ifMatch = resolveIfMatch(options.ifMatch);
  if (ifMatch) headers['If-Match'] = ifMatch;
  return {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
    body,
  };
}

/** 写请求前确保已有 CSRF token；未初始化时通过 auth/me 获取（GET 不递归）。 */
async function ensureCsrfToken(): Promise<void> {
  if (csrfToken) return;
  try {
    const response = await fetch(apiUrl('authMe'), {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!response.ok) return;
    const payload = await response.json().catch(() => null);
    const token = isRecord(payload) && isRecord(payload.data) ? payload.data.csrfToken : null;
    if (typeof token === 'string' && token) csrfToken = token;
  } catch {
    // 获取失败时仍发出请求，由服务端返回 403。
  }
}

/** JSON 管理请求（含响应头）：基址/查询序列化/错误/CSRF/超时/401/ETag 唯一出口。 */
export interface ResponseWithHeaders<T> {
  data: T;
  headers: Headers;
}

export async function requestWithHeaders<T>(
  op: ApiOperationId,
  options: RequestOptions = {},
): Promise<ResponseWithHeaders<T>> {
  if (WRITE_METHODS.has((options.method || 'GET').toUpperCase())) await ensureCsrfToken();
  const url = appendQuery(apiUrl(op, options.params), options.query);
  const body =
    options.body === undefined || options.body === null ? undefined : JSON.stringify(options.body);
  const { response, cleanup } = await send(url, buildInit(options, body), options);
  cleanup();
  if (!response.ok) {
    const data = await readBody(response);
    handleUnauthorized(response.status, options);
    const error = readErrorBody(data, response.status);
    if (response.status === 429) {
      throw new ApiError({
        message: error.message,
        status: error.status,
        code: error.code,
        data: error.data,
        fieldErrors: error.fieldErrors,
        requestId: error.requestId,
        details: error.details,
        retryAfterSeconds: retryAfterSeconds(response),
      });
    }
    throw error;
  }
  const payload = await readBody(response);
  if (isRecord(payload) && isRecord(payload.data) && typeof payload.data.csrfToken === 'string') {
    csrfToken = payload.data.csrfToken;
  }
  return { data: payload as T, headers: response.headers };
}

/** JSON 管理请求：仅返回响应体 data。 */
export async function request<T>(op: ApiOperationId, options: RequestOptions = {}): Promise<T> {
  return (await requestWithHeaders<T>(op, options)).data;
}

/** 文件名安全化：去掉路径分隔符、控制字符与 `..`，避免 `Content-Disposition` 注入穿越。 */
export function safeFilename(value: string, fallback: string): string {
  const name = value
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.replace(/[\u0000-\u001f\u007f"]/g, '') // eslint-disable-line no-control-regex -- 清洗控制字符
    .trim();
  if (!name || name === '.' || name === '..') return fallback;
  return name;
}

export function filenameFromDisposition(value: string): string {
  const extended = /filename\*=UTF-8''([^;]+)/i.exec(value);
  if (extended) {
    try {
      return decodeURIComponent(extended[1].trim());
    } catch {
      /* 非法编码时退回 filename */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(value);
  return plain ? plain[1].trim() : '';
}

/** 下载附件：JSON 错误体同样映射为 ApiError；401/429 与普通请求同口径。 */
export async function requestFile(
  op: ApiOperationId,
  options: RequestOptions = {},
  fallbackName = 'download.bin',
): Promise<FileResult> {
  const url = appendQuery(apiUrl(op, options.params), options.query);
  const body =
    options.body === undefined || options.body === null ? undefined : JSON.stringify(options.body);
  const { response, cleanup } = await send(url, buildInit(options, body), {
    ...options,
    timeoutMs: options.timeoutMs ?? FILE_TIMEOUT_MS,
  });
  cleanup();
  if (!response.ok) {
    const data = await readBody(response);
    handleUnauthorized(response.status, options);
    const error = readErrorBody(data, response.status);
    throw new ApiError({
      message: error.message,
      status: error.status,
      code: error.code,
      data: error.data,
      fieldErrors: error.fieldErrors,
      requestId: error.requestId,
      details: error.details,
      retryAfterSeconds: response.status === 429 ? retryAfterSeconds(response) : 0,
    });
  }
  const filename = safeFilename(
    filenameFromDisposition(response.headers.get('content-disposition') || ''),
    fallbackName,
  );
  const rowsHeader = response.headers.get('x-export-rows');
  const rows = rowsHeader === null ? Number.NaN : Number(rowsHeader);
  const meta = Number.isFinite(rows)
    ? {
        rows,
        truncated: response.headers.get('x-export-truncated') === 'true',
      }
    : undefined;
  return { blob: await response.blob(), filename, meta };
}
