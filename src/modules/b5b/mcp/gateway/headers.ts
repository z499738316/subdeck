/*
 * B5b 网关外部面响应头：补齐旧入口的全局安全头与允许新增的 x-request-id/HSTS。
 * 只依赖 3.0 平台 infra 与 shared 常量，不 import http 层。
 */
import { isTrustedProxyRequest } from '../../../../infra/client-ip.js';
import { HSTS_VALUE, PERMISSIONS_POLICY } from '../../../../shared/security-headers.js';

const REQUEST_ID_HEADER = 'x-request-id';

/** 原始请求 seam（Fastify request.raw；只声明安全头判断用到的成员）。 */
export interface SecurityHeadersRawRequest {
  socket?: { encrypted?: unknown } | null;
  headers?: { [key: string]: string | string[] | undefined };
}

/** 请求 seam（Fastify request；raw 由路由层注入）。 */
export interface SecurityHeadersRequest {
  id?: unknown;
  raw?: SecurityHeadersRawRequest | null;
}

function firstHeaderValue(value: unknown) {
  if (typeof value !== 'string') return '';
  return value.split(',')[0].trim().toLowerCase();
}

function isHttpsRequest(rawRequest: SecurityHeadersRawRequest | null | undefined) {
  if (!rawRequest) return false;
  if (rawRequest.socket?.encrypted) return true;
  if (!isTrustedProxyRequest(rawRequest)) return false;
  return firstHeaderValue(rawRequest.headers?.['x-forwarded-proto']) === 'https';
}

export function externalBaseHeaders(request: SecurityHeadersRequest | null | undefined) {
  const headers: { [key: string]: unknown } = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': PERMISSIONS_POLICY,
  };
  if (request?.id) headers[REQUEST_ID_HEADER] = request.id;
  if (isHttpsRequest(request?.raw)) headers['Strict-Transport-Security'] = HSTS_VALUE;
  return headers;
}

/** 旧安全头必须是全局默认；本函数只用于测试/排障断言。 */
export const EXTERNAL_SECURITY_HEADERS = Object.freeze([
  'x-content-type-options',
  'referrer-policy',
  'x-frame-options',
]);
