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

function firstHeaderValue(value) {
  if (typeof value !== 'string') return '';
  return value.split(',')[0].trim().toLowerCase();
}

/** HTTPS 判定：直连 TLS 或可信代理转发；不可信代理头一律忽略。 */
export function isHttpsRequest(rawRequest) {
  if (!rawRequest) return false;
  if (rawRequest.socket?.encrypted) return true;
  if (!isTrustedProxyRequest(rawRequest)) return false;
  return firstHeaderValue(rawRequest.headers?.['x-forwarded-proto']) === 'https';
}

/** 基础安全头 + 条件 HSTS；重复调用幂等。 */
export function applySecurityHeaders(reply, rawRequest) {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Permissions-Policy', PERMISSIONS_POLICY);
  if (isHttpsRequest(rawRequest)) reply.header('Strict-Transport-Security', HSTS_VALUE);
}

function applyHtmlCsp(reply) {
  const contentType = String(reply.getHeader('content-type') || '').toLowerCase();
  if (!contentType.startsWith('text/html')) return;
  if (reply.getHeader('content-security-policy')) return;
  reply.header('Content-Security-Policy', CSP_POLICY);
}

export async function registerSecurityHeaders(app) {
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
    applySecurityHeaders(reply, request.raw);
  });
  app.addHook('onSend', async (request, reply, payload) => {
    applySecurityHeaders(reply, request.raw);
    applyHtmlCsp(reply);
    return payload;
  });
}
