import { ApiError } from '../errors';
import { secretVault } from '../secret-vault';
import type { JsonObject } from '../api-types';

const API_BASE = '/deck/api';

export type RequestOptions = {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  skipAuthHandler?: boolean;
  raw?: boolean;
};

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function withQuery(path: string, params: JsonObject = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function encodeBody(options: RequestOptions): {
  headers: Record<string, string>;
  body: string | undefined;
} {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (options.body === undefined || options.body === null) return { headers, body: undefined };
  headers['Content-Type'] = 'application/json';
  return { headers, body: JSON.stringify(options.body) };
}

async function send(url: string, options: RequestOptions): Promise<Response> {
  const { headers, body } = encodeBody(options);
  try {
    return await fetch(url, {
      method: options.method || 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: options.signal,
      headers,
      body,
    });
  } catch (error) {
    if (isRecord(error) && error.name === 'AbortError') throw error;
    if (isRecord(error) && error.name === 'TimeoutError') {
      throw new ApiError('请求超时，请稍后重试', 408, null);
    }
    throw new ApiError('网络连接失败，请检查服务是否正常运行', 0, null);
  }
}

async function readBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return response.text().catch(() => '');
  }
  return response.json().catch(() => null);
}

function errorMessage(data: unknown, status: number): string {
  if (isRecord(data) && isRecord(data.error) && typeof data.error.message === 'string') {
    if (data.error.message) return data.error.message;
  }
  if (typeof data === 'string' && data.trim() && data.length < 200) return data.trim();
  return `请求失败（${status}）`;
}

function retryAfter(response: Response, data: unknown): number {
  const header = Number(response.headers.get('retry-after') || 0);
  const body =
    isRecord(data) && typeof data.retryAfterSeconds === 'number' ? data.retryAfterSeconds : 0;
  return header || body;
}

function handleUnauthorized(status: number, options: RequestOptions): void {
  if (status !== 401 || options.skipAuthHandler) return;
  secretVault.clear();
  unauthorizedHandler?.();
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

/**
 * 下载附件（管理员会话）：返回 blob 与服务端安全文件名；错误与 request 同一口径。
 * 用于安装脚本/离线包等不能整包进 JSON 的响应。
 */
export async function requestFile(
  path: string,
  options: RequestOptions = {},
  fallbackName = 'download.bin',
): Promise<{ blob: Blob; filename: string }> {
  const url = path.startsWith('/api/') ? `${API_BASE}${path.slice(4)}` : path;
  const response = await send(url, options);
  if (!response.ok) {
    const data = await readBody(response);
    handleUnauthorized(response.status, options);
    throw new ApiError(
      errorMessage(data, response.status),
      response.status,
      data,
      retryAfter(response, data),
    );
  }
  const filename =
    filenameFromDisposition(response.headers.get('content-disposition') || '') || fallbackName;
  return { blob: await response.blob(), filename };
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const url = path.startsWith('/api/') ? `${API_BASE}${path.slice(4)}` : path;
  const response = await send(url, options);
  if (options.raw) {
    if (!response.ok) throw new ApiError(`请求失败（${response.status}）`, response.status, null);
    return (await response.text()) as T;
  }
  const data = await readBody(response);
  if (!response.ok) {
    handleUnauthorized(response.status, options);
    throw new ApiError(
      errorMessage(data, response.status),
      response.status,
      data,
      retryAfter(response, data),
    );
  }
  return data as T;
}
