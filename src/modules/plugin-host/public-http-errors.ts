/* 公共插件路由固定错误体、CORS/安全头输出与未匹配方法兜底（不泄露内部/插件信息）。 */
import { randomUUID } from 'node:crypto';
import {
  PUBLIC_HTTP_ALLOW,
  PUBLIC_HTTP_CONNECT_CLOSE_MS,
  PUBLIC_HTTP_METHODS,
} from './plugin-http-limits.js';
import { basePublicResponseHeaders, optionsResponseHeaders } from './public-http-headers.js';
import type { PublicRawRequestLike } from './public-http-headers.js';

const STATUS_TEXT: Readonly<Record<number, string>> = Object.freeze({
  200: 'OK',
  204: 'No Content',
  400: 'Bad Request',
  401: 'Unauthorized',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
});

export const PUBLIC_HTTP_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  invalid_path: '请求路径不合法',
  invalid_query: '查询参数不合法',
  invalid_headers: '请求头不合法',
  invalid_body: '请求体不合法',
  invalid_credential: '无效的凭据',
  not_found: 'Not Found',
  method_not_allowed: '请求方法不被允许',
  request_timeout: '请求体超时',
  payload_too_large: '请求体过大',
  unsupported_encoding: '不支持的请求编码',
  rate_limited: '请求过于频繁',
  plugin_busy: '插件并发已满',
  plugin_error: '插件处理失败',
  plugin_unavailable: '插件暂不可用',
  plugin_timeout: '插件响应超时',
});

export interface PublicRawResponseLike {
  headersSent?: boolean;
  writableEnded?: boolean;
  writeHead(status: number, headers: Record<string, string>): unknown;
  write(chunk: unknown): boolean;
  end(payload?: unknown): unknown;
  destroy(): unknown;
  flushHeaders?(): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
}

export function newPublicRequestId(): string {
  return randomUUID();
}

export function publicErrorPayload(code: string): string {
  const message = PUBLIC_HTTP_ERROR_MESSAGES[code] || '操作失败';
  return JSON.stringify({
    error: { message, type: 'plugin_http_error', param: null, code },
  });
}

export function sendPublicError(
  res: PublicRawResponseLike,
  request: PublicRawRequestLike | null | undefined,
  status: number,
  code: string,
  requestId: string,
  extraHeaders: Record<string, string> = {},
): void {
  if (res.headersSent || res.writableEnded) {
    try {
      res.destroy();
    } catch {
      /* 已关闭 */
    }
    return;
  }
  try {
    res.writeHead(status, {
      ...basePublicResponseHeaders(request, requestId),
      'content-type': 'application/json; charset=utf-8',
      ...extraHeaders,
    });
    res.end(publicErrorPayload(code));
  } catch {
    try {
      res.destroy();
    } catch {
      /* 已关闭 */
    }
  }
}

export interface PublicSocketLike {
  write(chunk: string): unknown;
  end?(data?: unknown, callback?: (...args: unknown[]) => void): unknown;
  destroy?(): unknown;
  destroyed?: boolean;
  writableEnded?: boolean;
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
  once?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface SocketResponseOptions {
  closeTimeoutMs?: number;
}

function destroySocket(socket: PublicSocketLike): void {
  try {
    socket.destroy?.();
  } catch {
    /* 已关闭 */
  }
}

function normalizeCloseTimeout(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : PUBLIC_HTTP_CONNECT_CLOSE_MS;
}

function writeSocketResponse(
  socket: PublicSocketLike,
  status: number,
  headers: Record<string, string>,
  body: string,
  close: () => void,
): void {
  const finalHeaders: Record<string, string> = { ...headers };
  const has = (name: string) => Object.keys(finalHeaders).some((key) => key.toLowerCase() === name);
  if (!has('content-length'))
    finalHeaders['content-length'] = String(Buffer.byteLength(body, 'utf8'));
  if (!has('connection')) finalHeaders['connection'] = 'close';
  const statusLine = `HTTP/1.1 ${status} ${STATUS_TEXT[status] || 'Error'}`;
  const head = `${statusLine}\r\n${Object.entries(finalHeaders)
    .map(([name, value]) => `${name}: ${value}`)
    .join('\r\n')}\r\n\r\n`;
  if (socket.destroyed) {
    close();
    return;
  }
  try {
    if (typeof socket.end === 'function') {
      // 写完成回调后主动销毁，不等待对端 FIN；响应数据已在 end 前交给内核发送。
      socket.end(`${head}${body}`, () => close());
    } else {
      socket.write(`${head}${body}`);
      close();
    }
  } catch {
    close();
  }
}

/**
 * 原始 TCP 响应适配器（CONNECT / Fastify 外建连接）：把 sendPublicError 输出的
 * 状态/头/固定 JSON 组装成完整 HTTP/1.1 响应并关闭连接，便于复用同一错误出口。
 * 生命周期：响应 flush 完成后立即 destroy；另以短时 unref 定时器兜底强制 destroy，
 * 覆盖半开/不读响应/未写出响应等路径，定时器在 close 时清理。
 */
class SocketResponseAdapter {
  writableEnded = false;
  private status = 500;
  private headers: Record<string, string> = {};
  private written = false;
  private ended = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly socket: PublicSocketLike,
    closeTimeoutMs?: number,
  ) {
    this.closed = socket.destroyed === true;
    if (this.closed) {
      this.ended = true;
      this.writableEnded = true;
      return;
    }
    if (typeof socket.once === 'function') socket.once('close', () => this.onSocketClose());
    if (typeof socket.on === 'function') socket.on('error', () => this.close());
    this.timer = setTimeout(() => this.close(), normalizeCloseTimeout(closeTimeoutMs));
    this.timer.unref?.();
  }

  get headersSent(): boolean {
    return this.written;
  }

  writeHead(code: number, values: Record<string, string>): this {
    if (!this.written) {
      this.status = code;
      this.headers = { ...values };
      this.written = true;
    }
    return this;
  }

  write(): boolean {
    return true;
  }

  end(payload?: unknown): this {
    if (!this.ended) {
      this.ended = true;
      this.writableEnded = true;
      writeSocketResponse(
        this.socket,
        this.status,
        this.headers,
        payload === undefined ? '' : String(payload),
        () => this.close(),
      );
    }
    return this;
  }

  destroy(): this {
    this.close();
    return this;
  }

  flushHeaders(): this {
    return this;
  }

  on(): this {
    return this;
  }

  once(): this {
    return this;
  }

  private onSocketClose(): void {
    this.closed = true;
    this.ended = true;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.ended = true;
    this.writableEnded = true;
    this.clearTimer();
    destroySocket(this.socket);
  }
}

export function createSocketResponse(
  socket: PublicSocketLike,
  options: SocketResponseOptions = {},
): PublicRawResponseLike {
  return new SocketResponseAdapter(
    socket,
    options.closeTimeoutMs,
  ) as unknown as PublicRawResponseLike;
}

export function sendPublicOptions(
  res: PublicRawResponseLike,
  request: PublicRawRequestLike | null | undefined,
  requestId: string,
): void {
  if (res.headersSent || res.writableEnded) return;
  try {
    res.writeHead(204, optionsResponseHeaders(request, requestId));
    res.end();
  } catch {
    try {
      res.destroy();
    } catch {
      /* 已关闭 */
    }
  }
}

export function isPublicHttpPath(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const pathname = rawUrl.split(/[?#]/)[0];
  return pathname === '/plugin-http' || pathname.startsWith('/plugin-http/');
}

export interface PublicFallbackDecision {
  status: number;
  code: string;
  extraHeaders: Record<string, string>;
}

const ALLOW_HEADER = { allow: PUBLIC_HTTP_ALLOW };

export function publicHttpFallbackDecision(
  method: string,
  rawUrl: unknown,
  options: { frameworkError?: boolean } = {},
): PublicFallbackDecision {
  if (!PUBLIC_HTTP_METHODS.includes(method as never)) {
    return { status: 405, code: 'method_not_allowed', extraHeaders: ALLOW_HEADER };
  }
  if (options.frameworkError) {
    const queryIndex = typeof rawUrl === 'string' ? rawUrl.indexOf('?') : -1;
    const query = queryIndex >= 0 ? (rawUrl as string).slice(queryIndex + 1) : '';
    if (query) {
      const badPercent = /%(?![0-9a-fA-F]{2})/.test(query);
      let badDecode = false;
      try {
        decodeURIComponent(query.replaceAll('+', ' '));
      } catch {
        badDecode = true;
      }
      if (badPercent || badDecode) return { status: 400, code: 'invalid_query', extraHeaders: {} };
    }
    return { status: 400, code: 'invalid_path', extraHeaders: {} };
  }
  const pathname = typeof rawUrl === 'string' ? rawUrl.split(/[?#]/)[0] : '';
  if (pathname === '/plugin-http' || pathname === '/plugin-http/') {
    return { status: 404, code: 'not_found', extraHeaders: {} };
  }
  return { status: 404, code: 'not_found', extraHeaders: {} };
}
