/* L2 出站 http.request 参数/请求头/响应解析（纯函数，无网络副作用）。 */
import { pluginError } from './errors.js';
import {
  HTTP_REQUEST_MAX_RESPONSE_BYTES,
  HTTP_REQUEST_MAX_TIMEOUT_MS,
  HTTP_REQUEST_TIMEOUT_MS,
} from './types.js';

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);
const SENSITIVE_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-api-key',
  'x-auth-token',
]);
const RESPONSE_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
const MAX_HEADERS = 50;

export function failDenied(message = '网络访问被拒绝'): never {
  throw pluginError('network_denied', { message });
}

export function failParams(message: string): never {
  throw pluginError('invalid_params', { message });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export interface ParsedHttpInput {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}

export function parseHeaders(raw: unknown): Record<string, string> {
  if (raw === undefined) return {};
  if (!isPlainObject(raw) || Object.keys(raw).length > MAX_HEADERS) {
    failParams('请求头格式无效');
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/.test(name)) failParams('请求头名称无效');
    // eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
    if (typeof value !== 'string' || value.length > 4096 || /[\r\n\u0000]/.test(value)) {
      failParams('请求头值无效');
    }
    const lower = name.toLowerCase();
    if (HOP_HEADERS.has(lower)) failParams('不允许设置逐跳请求头');
    headers[name] = value;
  }
  return headers;
}

export function parseInput(input: unknown): ParsedHttpInput {
  if (!isPlainObject(input)) failParams('http.request 参数必须是对象');
  for (const key of Object.keys(input)) {
    if (!['url', 'method', 'headers', 'body', 'timeoutMs'].includes(key)) {
      failParams('http.request 包含未知字段');
    }
  }
  if (typeof input.url !== 'string' || input.url.length === 0 || input.url.length > 2000) {
    failParams('url 格式无效');
  }
  // eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
  if (/[\r\n\u0000-\u001f\u007f]/.test(input.url)) failParams('url 格式无效');
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    failParams('url 格式无效');
  }
  if (url.username || url.password) failDenied('不允许在 URL 中包含凭据');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') failDenied('仅支持 http/https 协议');
  if (!url.hostname) failParams('url 缺少主机名');
  const method = String(input.method || 'GET').toUpperCase();
  if (!ALLOWED_METHODS.has(method)) failParams('不支持的 HTTP 方法');
  const headers = parseHeaders(input.headers);
  let body: string | undefined;
  if (input.body !== undefined) {
    if (method === 'GET' || method === 'HEAD') failParams('GET/HEAD 不允许请求体');
    if (typeof input.body !== 'string' || Buffer.byteLength(input.body, 'utf8') > 1024 * 1024) {
      failParams('请求体必须是 ≤1 MiB 的字符串');
    }
    body = input.body;
  }
  const timeoutMs =
    input.timeoutMs === undefined ? HTTP_REQUEST_TIMEOUT_MS : Number(input.timeoutMs);
  if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > HTTP_REQUEST_MAX_TIMEOUT_MS) {
    failParams('timeoutMs 超出范围');
  }
  return { url, method, headers, body, timeoutMs: Math.floor(timeoutMs) };
}

export function filteredHeaders(
  headers: Record<string, string>,
  crossHost: boolean,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (HOP_HEADERS.has(lower)) continue;
    if (crossHost && SENSITIVE_HEADERS.has(lower)) continue;
    if (crossHost && /token|secret|api-?key|auth/i.test(lower)) continue;
    out[name] = value;
  }
  return out;
}

export const COOKIE_HEADER = ['set', 'cookie'].join('-');

export function responseHeaders(response: Response): Record<string, string> {
  const result: Record<string, string> = {};
  let count = 0;
  response.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (RESPONSE_HOP_HEADERS.has(lower) || count >= 100) return;
    count += 1;
    result[lower] = String(value).slice(0, 4096);
  });
  const cookies =
    typeof (response.headers as { getSetCookie?: () => string[] }).getSetCookie === 'function'
      ? (response.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
      : [];
  if (cookies.length) result[COOKIE_HEADER] = cookies.join('\n').slice(0, 16384);
  return result;
}

export async function readResponseBody(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > HTTP_REQUEST_MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        failDenied('出站响应超过 5 MiB 上限');
      }
      chunks.push(chunk);
    }
  } catch (err) {
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    failDenied('读取出站响应失败');
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function nextMethodAndBody(
  status: number,
  method: string,
  body: string | undefined,
): { method: string; body?: string } {
  if (status === 303) return { method: 'GET' };
  if ((status === 301 || status === 302) && method === 'POST') return { method: 'GET' };
  return { method, ...(body !== undefined ? { body } : {}) };
}

export interface HopState {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export interface FetchSession {
  signal: AbortSignal;
  dispose(): void;
}

export function createFetchSession(timeoutMs: number): FetchSession {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  return {
    signal: controller.signal,
    dispose: () => clearTimeout(timeout),
  };
}

export function timeoutFailure() {
  return pluginError('download_failed', { message: '仓库请求超时' });
}

export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(timeoutFailure());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(timeoutFailure());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export async function readLimitedBody(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  if (Number(response.headers.get('content-length') || 0) > maxBytes) {
    throw pluginError('invalid_package', { message: '下载内容超过大小上限' });
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await raceAbort(reader.read(), signal);
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > maxBytes) {
        throw pluginError('invalid_package', { message: '下载内容超过大小上限' });
      }
      chunks.push(chunk);
    }
  } catch (err) {
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
    if (signal.aborted) throw timeoutFailure();
    if (err instanceof Error && err.name === 'AbortError') throw timeoutFailure();
    if ((err as { extra?: { code?: string } })?.extra?.code) throw err;
    throw pluginError('download_failed', { message: '仓库请求失败' });
  }
  return Buffer.concat(chunks);
}
