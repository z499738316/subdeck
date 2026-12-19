/* 公共插件路由请求/响应头白名单、PAT 隔离、CORS 与宿主固定响应头。 */
import { isTrustedProxyRequest } from '../../infra/client-ip.js';
import { HSTS_VALUE, PERMISSIONS_POLICY } from '../../shared/security-headers.js';
import {
  PUBLIC_HTTP_ALLOW_HEADERS,
  PUBLIC_HTTP_ALLOW,
  PUBLIC_HTTP_EXPOSE_HEADERS,
} from './plugin-http-limits.js';

export interface PublicRawRequestLike {
  headers?: Record<string, string | string[] | undefined>;
  socket?: { encrypted?: unknown; remoteAddress?: string; [key: symbol]: unknown };
  connection?: { remoteAddress?: string };
}

const REQUEST_HEADER_WHITELIST = Object.freeze([
  'content-type',
  'accept',
  'accept-language',
  'authorization',
  'x-api-key',
  'user-agent',
  'anthropic-version',
  'anthropic-beta',
  'openai-organization',
  'openai-project',
  'idempotency-key',
  'x-session-id',
]);
const MAX_HEADER_VALUE_BYTES = 4096;
const MAX_FORWARDED_HEADERS = 32;
const MAX_FORWARDED_BYTES = 16 * 1024;
const MAX_CONTENT_TYPE_CHARS = 200;
const MAX_USER_AGENT_CHARS = 300;
const HEADER_VALUE_FORBIDDEN = /[\u0000-\u0008\u000a-\u001f\u007f]/; // eslint-disable-line no-control-regex -- 拒绝控制字符
const NON_LATIN1 = /[Ā-￿]/;
const HEADER_NAME_PATTERN = /^[a-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const CONTENT_TYPE_PATTERN =
  /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+(?:\s*;\s*charset=utf-8)?$/i;
const RESPONSE_EXACT_HEADERS = new Set([
  'content-type',
  'content-disposition',
  'retry-after',
  'www-authenticate',
  'openai-processing-ms',
]);
const RESPONSE_HEADER_LIMITS: Readonly<Record<string, number>> = Object.freeze({
  'content-type': 100,
  'content-disposition': 512,
  'retry-after': 64,
  'www-authenticate': 512,
  'openai-processing-ms': 128,
});
const MAX_RESPONSE_HEADERS = 20;
const MAX_RATE_LIMIT_HEADERS = 8;

function headerValues(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string[] {
  const raw = headers[name];
  if (raw === undefined) return [];
  if (Array.isArray(raw)) return raw.filter((item) => typeof item === 'string');
  return typeof raw === 'string' ? [raw] : [];
}

function splitJoined(values: string[]): string[] {
  return values.flatMap((item) => item.split(',')).map((item) => item.trim());
}

function isPatValue(name: string, value: string): boolean {
  const trimmed = value.trim();
  if (name === 'authorization') return /^bearer[ \t]+pat_/i.test(trimmed);
  return trimmed.toLowerCase().startsWith('pat_');
}

/** PAT/管理员凭据识别：Bearer pat_... 或 X-API-Key pat_... 一律宿主 401，不触达插件。 */
export function hasPatCredential(headers: Record<string, string | string[] | undefined>): boolean {
  for (const name of ['authorization', 'x-api-key']) {
    for (const candidate of splitJoined(headerValues(headers, name))) {
      if (candidate && isPatValue(name, candidate)) return true;
    }
  }
  return false;
}

function forwardValueOf(name: string, raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (name === 'user-agent') return value.slice(0, MAX_USER_AGENT_CHARS);
  return value;
}

export type PublicHeadersResult =
  | { ok: true; headers: Record<string, string> }
  | { ok: false; code: 'invalid_headers' | 'invalid_credential' };

/** 校验并构建转发给插件的安全请求头（小写白名单 + 宿主 UUID x-request-id 覆盖）。 */
export function buildPublicRequestHeaders(
  rawHeaders: Record<string, string | string[] | undefined>,
  requestId: string,
): PublicHeadersResult {
  const headers: Record<string, string> = {};
  let count = 0;
  let totalBytes = 0;
  for (const name of REQUEST_HEADER_WHITELIST) {
    const values = headerValues(rawHeaders, name);
    if (values.length === 0) continue;
    const joined = values.join(', ');
    if (HEADER_VALUE_FORBIDDEN.test(joined)) {
      return { ok: false, code: 'invalid_headers' };
    }
    if (Buffer.byteLength(joined, 'utf8') > MAX_HEADER_VALUE_BYTES) {
      return { ok: false, code: 'invalid_headers' };
    }
    if (name === 'content-type' && joined.trim().length > MAX_CONTENT_TYPE_CHARS) {
      return { ok: false, code: 'invalid_headers' };
    }
    const value = forwardValueOf(name, joined);
    if (value === null) continue;
    headers[name] = value;
    count += 1;
    totalBytes += name.length + Buffer.byteLength(value, 'utf8');
  }
  headers['x-request-id'] = requestId;
  count += 1;
  totalBytes += 'x-request-id'.length + requestId.length;
  if (count > MAX_FORWARDED_HEADERS || totalBytes > MAX_FORWARDED_BYTES) {
    return { ok: false, code: 'invalid_headers' };
  }
  if (hasPatCredential(rawHeaders)) return { ok: false, code: 'invalid_credential' };
  return { ok: true, headers };
}

export function isAllowedResponseHeaderName(name: string): boolean {
  if (!HEADER_NAME_PATTERN.test(name)) return false;
  if (RESPONSE_EXACT_HEADERS.has(name)) return true;
  return name.startsWith('x-ratelimit-') && name.length <= 64;
}

function headerValueLimit(name: string): number {
  return RESPONSE_HEADER_LIMITS[name] ?? 128;
}

export function isValidResponseHeaderValue(name: string, value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (HEADER_VALUE_FORBIDDEN.test(value) || NON_LATIN1.test(value)) return false;
  if (Buffer.byteLength(value, 'utf8') > headerValueLimit(name)) return false;
  if (Buffer.byteLength(value, 'utf8') > MAX_HEADER_VALUE_BYTES) return false;
  if (name === 'content-type') return CONTENT_TYPE_PATTERN.test(value);
  return true;
}

export type ResponseHeadersResult = { ok: true; headers: Record<string, string> } | { ok: false };

/** 校验插件响应头集合（白名单、数量、x-ratelimit 前缀上限与单值上限）。 */
export function validatePluginResponseHeaders(raw: unknown): ResponseHeadersResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_RESPONSE_HEADERS) return { ok: false };
  const headers: Record<string, string> = {};
  let rateLimitCount = 0;
  for (const [rawName, rawValue] of entries) {
    if (typeof rawName !== 'string') return { ok: false };
    const name = rawName.toLowerCase();
    if (rawName !== name) return { ok: false };
    if (!isAllowedResponseHeaderName(name)) return { ok: false };
    if (!isValidResponseHeaderValue(name, rawValue)) return { ok: false };
    if (name.startsWith('x-ratelimit-')) rateLimitCount += 1;
    headers[name] = rawValue as string;
  }
  if (rateLimitCount > MAX_RATE_LIMIT_HEADERS) return { ok: false };
  return { ok: true, headers };
}

function firstHeader(request: PublicRawRequestLike | null | undefined, name: string): string {
  const raw = request?.headers?.[name];
  if (Array.isArray(raw)) return String(raw[0] ?? '');
  return typeof raw === 'string' ? raw : '';
}

export function isHttpsPublicRequest(request: PublicRawRequestLike | null | undefined): boolean {
  if (!request) return false;
  if (request.socket?.encrypted) return true;
  if (!isTrustedProxyRequest(request)) return false;
  return firstHeader(request, 'x-forwarded-proto').split(',')[0].trim().toLowerCase() === 'https';
}

/** 宿主固定响应头（安全头 + CORS + no-store + X-Request-Id + 可信 HTTPS HSTS）。 */
export function basePublicResponseHeaders(
  request: PublicRawRequestLike | null | undefined,
  requestId: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'permissions-policy': PERMISSIONS_POLICY,
    'x-request-id': requestId,
    'access-control-allow-origin': '*',
    vary: 'Origin',
    'access-control-expose-headers': PUBLIC_HTTP_EXPOSE_HEADERS,
  };
  if (isHttpsPublicRequest(request)) headers['strict-transport-security'] = HSTS_VALUE;
  return headers;
}

export function optionsResponseHeaders(
  request: PublicRawRequestLike | null | undefined,
  requestId: string,
): Record<string, string> {
  return {
    ...basePublicResponseHeaders(request, requestId),
    'access-control-allow-methods': PUBLIC_HTTP_ALLOW,
    'access-control-allow-headers': PUBLIC_HTTP_ALLOW_HEADERS,
    'access-control-max-age': '600',
  };
}

export const PUBLIC_HTTP_CORS_HEADER_KEYS = Object.freeze([
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-max-age',
  'access-control-expose-headers',
  'access-control-allow-credentials',
  'vary',
]);

export const PUBLIC_HTTP_FORBIDDEN_PLUGIN_HEADERS = Object.freeze([
  'set-cookie',
  'cookie',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'upgrade',
  'location',
  'server',
  'via',
  'x-request-id',
]);
