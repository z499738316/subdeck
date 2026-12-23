/*
 * L2 插件页面路由：
 * - GET/HEAD /plugin-ui/:id/*：仅启用且有 ui 插件的可服务静态根（ui/ 页面、lib/ 共享纯逻辑），
 *   专用 CSP sandbox + SAMEORIGIN；
 * - /plugin-api/:id/*：仅 Authorization Bearer 插件短期 token（不落管理员会话/PAT），
 *   CORS 仅允许沙箱 iframe（Origin:null 或无 Origin）且无凭据，OPTIONS 只做预检。
 */
import { HttpError } from '../../../infra/errors.js';
import type { PluginHostService } from '../../../modules/plugin-host/service.js';
import {
  PUBLIC_HTTP_ALLOW,
  PUBLIC_HTTP_CONNECT_CLOSE_MS,
  PUBLIC_HTTP_METHODS,
} from '../../../modules/plugin-host/plugin-http-limits.js';
import {
  createSocketResponse,
  isPublicHttpPath,
  newPublicRequestId,
  publicHttpFallbackDecision,
  sendPublicError,
} from '../../../modules/plugin-host/public-http-errors.js';
import type { PublicSocketLike } from '../../../modules/plugin-host/public-http-errors.js';
import {
  PLUGIN_UI_CSP,
  buildPluginUiCsp,
  pluginUiCspForRequest,
} from '../../../modules/plugin-host/plugin-ui-csp.js';

interface SurfaceRequest {
  method?: unknown;
  params: Record<string, string>;
  query?: Record<string, unknown>;
  headers?: Record<string, unknown>;
  body?: unknown;
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { encrypted?: unknown; remoteAddress?: unknown; [key: symbol]: unknown };
    connection?: { remoteAddress?: unknown };
  };
}

interface SurfaceReply {
  header(name: string, value: string): SurfaceReply;
  type(value: string): SurfaceReply;
  code(status: number): SurfaceReply;
  send(payload?: unknown): unknown;
}

interface SurfaceApp {
  get(
    path: string,
    options: unknown,
    handler: (request: SurfaceRequest, reply: SurfaceReply) => unknown,
  ): unknown;
  route(options: {
    method: string | string[];
    url: string;
    config?: Record<string, unknown>;
    bodyLimit?: number;
    handler: (request: SurfaceRequest, reply: SurfaceReply) => unknown;
    onRequest?: (request: SurfaceRequest, reply: SurfaceReply) => unknown;
  }): unknown;
}

interface PublicRawReply extends SurfaceReply {
  hijack(): unknown;
  raw: {
    headersSent?: boolean;
    destroy(): unknown;
  };
}

interface SurfaceContext {
  services?: { pluginHost?: PluginHostService };
}

const API_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const API_RATE_LIMIT = Object.freeze({ max: 120, windowMs: 60_000, key: 'ip' });

function serviceOf(context: SurfaceContext): PluginHostService {
  const service = context.services?.pluginHost;
  if (!service) throw new Error('pluginHost 服务未装配');
  return service;
}

function headerOf(
  headers: Record<string, unknown> | Record<string, string | string[] | undefined>,
  name: string,
): string {
  const value = (headers as Record<string, unknown>)[name];
  if (Array.isArray(value)) return String(value[0] ?? '');
  return typeof value === 'string' ? value : '';
}

function notFound(reply: SurfaceReply) {
  reply.header('Cache-Control', 'no-store');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('X-Content-Type-Options', 'nosniff');
  return reply.code(404).type('text/plain; charset=utf-8').send('Not Found');
}

function uiHandler(context: SurfaceContext) {
  return (request: SurfaceRequest, reply: SurfaceReply) => {
    const id = String(request.params?.id || '');
    const wildcard = String(request.params?.['*'] ?? '');
    const head = String(request.method || '').toUpperCase() === 'HEAD';
    const result = serviceOf(context).readUiFile(id, wildcard);
    if (!result) return notFound(reply);
    reply.header('Cache-Control', result.cacheControl);
    // CSP 按请求构建（七条 URL 类指令追加本次对外 origin，解析不出回退修复前常量）；
    // 必须无条件写入：缺 CSP 等于缺 sandbox（E2）。header 覆盖式设置，恰好一份。
    reply.header('Content-Security-Policy', pluginUiCspForRequest(request.raw));
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    reply.type(result.contentType);
    reply.code(200);
    return reply.send(head ? undefined : result.buffer);
  };
}

function plainQuery(query: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!query) return out;
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value;
    }
  }
  return out;
}

function bodyToText(body: unknown, contentType: string): string {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  if (contentType.includes('application/json')) {
    try {
      return JSON.stringify(body);
    } catch {
      return '';
    }
  }
  return String(body);
}

function applyCorsHeaders(reply: SurfaceReply, origin: string): void {
  reply.header('Vary', 'Origin');
  if (origin === 'null') reply.header('Access-Control-Allow-Origin', 'null');
  reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
  reply.header('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  reply.header('Access-Control-Max-Age', '600');
}

function apiHandler(context: SurfaceContext) {
  return async (request: SurfaceRequest, reply: SurfaceReply) => {
    const origin = headerOf(request.headers || {}, 'origin');
    applyCorsHeaders(reply, origin);
    reply.header('Cache-Control', 'no-store');
    if (origin && origin !== 'null') {
      throw new HttpError(403, '没有访问权限', { code: 'forbidden' });
    }
    const method = String(request.method || '').toUpperCase();
    if (method === 'OPTIONS') {
      return reply.code(204).send();
    }
    const id = String(request.params?.id || '');
    const wildcard = String(request.params?.['*'] ?? '');
    const rawHeaders = request.raw?.headers || {};
    const headers: Record<string, string | string[] | undefined> = {};
    for (const key of ['authorization', 'content-type', 'accept', 'cookie', 'origin']) {
      if (rawHeaders[key] !== undefined) headers[key] = rawHeaders[key];
    }
    const contentType = String(headers['content-type'] || '');
    const result = await serviceOf(context).handleApi(id, {
      method,
      subpath: wildcard ? `/${wildcard}` : '/',
      query: plainQuery(request.query),
      headers,
      body: bodyToText(request.body, contentType),
      contentType: contentType.split(';')[0].trim().toLowerCase(),
    });
    reply.header('Cache-Control', 'no-store');
    reply.type(result.contentType);
    return reply.code(result.status).send(result.body);
  };
}

function publicHttpHandler(context: SurfaceContext) {
  return async (request: SurfaceRequest, reply: SurfaceReply): Promise<unknown> => {
    const publicReply = reply as PublicRawReply;
    publicReply.hijack();
    try {
      await serviceOf(context).publicHttp(request.raw as never, publicReply.raw as never);
    } catch {
      try {
        if (!publicReply.raw.headersSent) {
          sendPublicError(
            publicReply.raw as never,
            request.raw as never,
            500,
            'plugin_error',
            newPublicRequestId(),
          );
        } else {
          publicReply.raw.destroy();
        }
      } catch {
        /* 连接已断开 */
      }
    }
    return undefined;
  };
}

function registerPublicHttpRoutes(app: SurfaceApp, context: SurfaceContext): void {
  const handler = publicHttpHandler(context);
  const options = {
    method: [...PUBLIC_HTTP_METHODS],
    config: { auth: false, external: true, accessLog: false },
    handler: async () => undefined,
    onRequest: async (request: SurfaceRequest, reply: SurfaceReply) => {
      await handler(request, reply);
    },
  };
  for (const url of ['/plugin-http', '/plugin-http/', '/plugin-http/*']) {
    app.route({ ...options, url });
  }
}

export function registerPluginHostSurfaceRoutes(app: SurfaceApp, context: SurfaceContext): void {
  const ui = uiHandler(context);
  app.route({
    method: ['GET', 'HEAD'],
    url: '/plugin-ui/:id/*',
    config: { auth: false },
    handler: ui,
  });
  const api = apiHandler(context);
  const apiOptions = {
    config: { auth: false, pluginApi: true, rateLimit: API_RATE_LIMIT },
    bodyLimit: 1024 * 1024,
    method: API_METHODS,
  };
  app.route({ ...apiOptions, url: '/plugin-api/:id/*', handler: api });
  app.route({ ...apiOptions, url: '/plugin-api/:id', handler: api });
  registerPublicHttpRoutes(app, context);
}

// 修复前常量保留导出（回退基线，测试逐字比对）；构建函数一并导出供测试。
export { PLUGIN_UI_CSP, buildPluginUiCsp };

export interface PluginHttpFallbackService {
  publicHttpFallback?(rawReq: never, rawRes: never, frameworkError: boolean): void;
}

/** 未匹配方法/框架错误的公共路由固定出口（405/404/400，带 CORS/安全头/固定错误体）。 */
export function handlePluginHttpFallback(
  request: { method?: unknown; raw?: unknown },
  reply: { hijack(): unknown; raw: { destroy(): unknown } },
  frameworkError: boolean,
  pluginHost?: PluginHttpFallbackService | null,
): boolean {
  const raw = request.raw as { url?: string } | undefined;
  const rawUrl = raw?.url;
  if (!isPublicHttpPath(rawUrl)) return false;
  try {
    reply.hijack();
    if (pluginHost && typeof pluginHost.publicHttpFallback === 'function') {
      pluginHost.publicHttpFallback(raw as never, reply.raw as never, frameworkError);
      return true;
    }
    const method = String(request.method || '').toUpperCase();
    const decision = publicHttpFallbackDecision(method, rawUrl, { frameworkError });
    sendPublicError(
      reply.raw as never,
      raw as never,
      decision.status,
      decision.code,
      newPublicRequestId(),
      decision.extraHeaders,
    );
  } catch {
    try {
      reply.raw.destroy();
    } catch {
      /* 连接已断开 */
    }
  }
  return true;
}

interface ConnectRequest {
  method?: unknown;
  url?: unknown;
  headers?: Record<string, string | string[] | undefined>;
  socket?: unknown;
  [key: string]: unknown;
}

interface ConnectServer {
  setMaxListeners?(count: number): unknown;
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
}

function resolveConnectCloseTimeout(getter?: () => number | null | undefined): number {
  const value = getter?.();
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : PUBLIC_HTTP_CONNECT_CLOSE_MS;
}

/**
 * 真实 TCP CONNECT：Node HTTP 服务器不把它当普通请求，必须挂在 server 'connect' 事件。
 * `/plugin-http/*` 复用固定 405；其余直接销毁；所有分支挂 error 监听、flush 后立即 destroy，
 * 短时 unref 定时器兜底，不等待对端 FIN；返回清理函数供宿主 preClose 销毁活跃连接。
 */
interface ConnectHandlerContext {
  getService: () => PluginHostService | null | undefined;
  getCloseTimeoutMs?: () => number | null | undefined;
  activeSockets: Set<PublicSocketLike>;
}

function destroyConnectSocket(socket: PublicSocketLike): void {
  try {
    socket.destroy?.();
  } catch {
    /* 连接已断开 */
  }
}

function respondToPublicConnect(
  request: ConnectRequest,
  socket: PublicSocketLike,
  context: ConnectHandlerContext,
): void {
  const response = createSocketResponse(socket, {
    closeTimeoutMs: resolveConnectCloseTimeout(context.getCloseTimeoutMs),
  });
  const service = context.getService();
  if (service && typeof service.publicHttpFallback === 'function') {
    service.publicHttpFallback(request as never, response as never, false);
  } else {
    sendPublicError(response, request as never, 405, 'method_not_allowed', newPublicRequestId(), {
      allow: PUBLIC_HTTP_ALLOW,
    });
  }
  if (!response.writableEnded) destroyConnectSocket(socket);
}

function handleConnectEvent(
  requestArg: unknown,
  socketArg: unknown,
  context: ConnectHandlerContext,
): void {
  const request = requestArg as ConnectRequest;
  const socket = socketArg as PublicSocketLike;
  context.activeSockets.add(socket);
  if (typeof socket.once === 'function') {
    socket.once('close', () => context.activeSockets.delete(socket));
  }
  if (typeof socket.on === 'function') {
    // 所有 CONNECT 分支先挂 error 监听，避免 RST/写错误成为未捕获异常。
    socket.on('error', () => destroyConnectSocket(socket));
  }
  try {
    const rawUrl = typeof request.url === 'string' ? request.url : '';
    if (!isPublicHttpPath(rawUrl)) {
      // 非公共路由不建立隧道、不返回响应，直接销毁原始 socket。
      destroyConnectSocket(socket);
      return;
    }
    respondToPublicConnect(request, socket, context);
  } catch {
    destroyConnectSocket(socket);
  }
}

export function registerPublicHttpConnectHandler(
  server: ConnectServer | null | undefined,
  getService: () => PluginHostService | null | undefined,
  options: { getCloseTimeoutMs?: () => number | null | undefined } = {},
): () => void {
  if (!server || typeof server.on !== 'function') return () => undefined;
  const activeSockets = new Set<PublicSocketLike>();
  const context: ConnectHandlerContext = {
    getService,
    getCloseTimeoutMs: options.getCloseTimeoutMs,
    activeSockets,
  };
  server.on('connect', (request, socket) => handleConnectEvent(request, socket, context));
  return () => {
    for (const socket of activeSockets) destroyConnectSocket(socket);
    activeSockets.clear();
  };
}
