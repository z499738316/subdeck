/*
 * 安全响应头（B1-AC-06）：
 * - 基础头覆盖所有响应（含错误/404/405/框架错误）；
 * - HSTS 只在可信 HTTPS（直连加密或可信代理 x-forwarded-proto 首值 https）；
 * - CSP 只补 HTML；静态层与本模块共用同一份 CSP 常量。
 * onSend 兜底补齐；frameworkErrors 不经过 onSend，由错误出口显式调用 applySecurityHeaders。
 */
import helmet from '@fastify/helmet';
import { isTrustedProxyRequest } from '../../infra/client-ip.js';
import { HSTS_VALUE, PERMISSIONS_POLICY } from '../../shared/security-headers.js';

export const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-src 'self'",
  "frame-ancestors 'none'",
].join('; ');

export { HSTS_VALUE, PERMISSIONS_POLICY };

/** 原始请求 seam：HTTPS 判定只读取 socket 与 headers。 */
interface RawRequestLike {
  socket?: { encrypted?: unknown; [key: symbol]: unknown };
  headers?: Record<string, string | string[] | undefined>;
}

/** Fastify 请求 seam：security 只读取 raw。 */
interface SecurityRequest {
  raw?: RawRequestLike | null;
}

/** 可写响应头的 reply seam：安全头写入统一入口（错误出口也可直接调用）。 */
interface HeaderReply {
  header(name: string, value: string): unknown;
}

/** Fastify reply seam：写安全头 + getHeader 判重。 */
interface SecurityReply extends HeaderReply {
  header(name: string, value: string): SecurityReply;
  getHeader(name: string): unknown;
}

/** Fastify 实例 seam：只使用插件注册与 onRequest/onSend hook。 */
interface SecurityApp {
  register(plugin: unknown, options: Record<string, unknown>): Promise<unknown>;
  addHook(
    name: 'onRequest' | 'onSend',
    handler: (
      request: SecurityRequest,
      reply: SecurityReply,
      payload?: unknown,
    ) => Promise<unknown>,
  ): unknown;
}

function firstHeaderValue(value: unknown) {
  if (typeof value !== 'string') return '';
  return value.split(',')[0].trim().toLowerCase();
}

/** HTTPS 判定：直连 TLS 或可信代理转发；不可信代理头一律忽略。 */
export function isHttpsRequest(rawRequest: RawRequestLike | null | undefined) {
  if (!rawRequest) return false;
  if (rawRequest.socket?.encrypted) return true;
  if (!isTrustedProxyRequest(rawRequest)) return false;
  return firstHeaderValue(rawRequest.headers?.['x-forwarded-proto']) === 'https';
}

/** 基础安全头 + 条件 HSTS；重复调用幂等。 */
export function applySecurityHeaders(
  reply: HeaderReply,
  rawRequest: RawRequestLike | null | undefined,
  options: { pluginUi?: boolean } = {},
) {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'no-referrer');
  if (options.pluginUi !== true) reply.header('X-Frame-Options', 'DENY');
  reply.header('Permissions-Policy', PERMISSIONS_POLICY);
  if (isHttpsRequest(rawRequest)) reply.header('Strict-Transport-Security', HSTS_VALUE);
}

function firstRawHeader(rawRequest: RawRequestLike | null | undefined, name: string): string {
  const value = rawRequest?.headers?.[name];
  if (Array.isArray(value)) return String(value[0] ?? '');
  return typeof value === 'string' ? value : '';
}

function isPluginApiRequest(rawRequest: RawRequestLike | null | undefined) {
  const raw = rawRequest as
    (RawRequestLike & { raw?: { url?: unknown }; url?: unknown }) | null | undefined;
  const url = raw?.raw?.url ?? raw?.url;
  if (typeof url !== 'string') return false;
  return url.split('?')[0].startsWith('/plugin-api/');
}

/** /plugin-api 错误与成功路径一致的 CORS 头（仅 Origin:null/无 Origin，无凭据）。 */
export function applyPluginApiCors(
  reply: HeaderReply,
  rawRequest: RawRequestLike | null | undefined,
) {
  const origin = firstRawHeader(rawRequest, 'origin');
  reply.header('Vary', 'Origin');
  if (origin === 'null') reply.header('Access-Control-Allow-Origin', 'null');
  reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
  reply.header('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  reply.header('Access-Control-Max-Age', '600');
}

function isPluginUiRequest(rawRequest: RawRequestLike | null | undefined) {
  const raw = rawRequest as
    (RawRequestLike & { raw?: { url?: unknown }; url?: unknown }) | null | undefined;
  const url = raw?.raw?.url ?? raw?.url;
  if (typeof url !== 'string') return false;
  return url.split('?')[0].startsWith('/plugin-ui/');
}

/**
 * /plugin-ui 静态资源对沙箱 iframe（opaque origin）的 CORS 头。
 * 插件页面以 `<script type="module">` 加载 ui/ 资源，属 CORS 模式请求；仅反射 Origin:null，
 * 不放行真实来源、不带凭据头，与 /plugin-api 同一口径。
 */
export function applyPluginUiCors(
  reply: HeaderReply,
  rawRequest: RawRequestLike | null | undefined,
) {
  const origin = firstRawHeader(rawRequest, 'origin');
  reply.header('Vary', 'Origin');
  if (origin === 'null') reply.header('Access-Control-Allow-Origin', 'null');
}

function applyHtmlCsp(reply: SecurityReply) {
  const contentType = String(reply.getHeader('content-type') || '').toLowerCase();
  if (!contentType.startsWith('text/html')) return;
  if (reply.getHeader('content-security-policy')) return;
  reply.header('Content-Security-Policy', CSP_POLICY);
}

export async function registerSecurityHeaders(app: SecurityApp) {
  await app.register(helmet, {
    contentSecurityPolicy: false,
    strictTransportSecurity: false,
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: false,
    crossOriginResourcePolicy: false,
    originAgentCluster: false,
    dnsPrefetchControl: false,
    xDownloadOptions: false,
    xPermittedCrossDomainPolicies: false,
    xXssProtection: false,
    referrerPolicy: { policy: 'no-referrer' },
    frameguard: { action: 'deny' },
    xContentTypeOptions: true,
    hidePoweredBy: true,
  });
  app.addHook('onRequest', async (request, reply) => {
    applySecurityHeaders(reply, request.raw, { pluginUi: isPluginUiRequest(request.raw) });
  });
  app.addHook('onSend', async (request, reply, payload) => {
    const pluginUi = isPluginUiRequest(request.raw);
    applySecurityHeaders(reply, request.raw, { pluginUi });
    if (isPluginApiRequest(request.raw)) applyPluginApiCors(reply, request.raw);
    if (pluginUi) applyPluginUiCors(reply, request.raw);
    if (!pluginUi) applyHtmlCsp(reply);
    return payload;
  });
}

/**
 * 合成路由 config：把「敏感面不暴露」的 AI 声明并入既有 config
 * （AI 暴露面属安全边界；契约 registry ai/aiReason 同值，等价性测试锁定）。
 */
export const AI_SENSITIVE_DECL = {
  ai: false,
  aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
} as const;

/** 把 AI 暴露声明并入既有 config 对象；返回值保持入参形状不变。 */
export function aiHidden<T extends object>(config: T): T & typeof AI_SENSITIVE_DECL {
  // 声明键后置展开：入参 config 不得覆盖 ai / aiReason（MIN-7）。
  return { ...config, ...AI_SENSITIVE_DECL };
}
