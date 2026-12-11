/*
 * CSRF / Origin 同源校验（B1-AC-04，默认方案 A）：
 * - 只校验非 GET/HEAD 的 /api/v1（按解码一次后的 pathname；/deck 已 404）；
 * - Origin 单值、http/https、无 userinfo/path/query；Host 无法确定即拒绝；
 * - Sec-Fetch-Site 出现时只允许 same-origin/none，与 Origin 冲突即拒绝；
 * - 只采信可信代理的 X-Forwarded-Host/-Proto；不设置 Fastify trustProxy；
 * - 豁免只认 config.csrf === false（严格布尔），B1 清单为空。
 */
import csrf from '@fastify/csrf-protection';
import { isTrustedProxyRequest } from '../../infra/client-ip.js';
import { decodePathname, sendApiError } from './errors.js';

const READ_METHODS = new Set(['GET', 'HEAD']);
const API_V1_PATTERN = /^\/api\/v1(?:\/|$)/;
const ALLOWED_FETCH_SITES = new Set(['same-origin', 'none']);
const HOST_PATTERN = /^(?:\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::\d{1,5})?$/;
const AUTHORITY_PATTERN = /^(?:\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::\d{1,5})?$/;
// eslint-disable-next-line no-control-regex -- 有意拒绝 Host/Origin 中的控制字符
const CONTROL_PATTERN = /[\u0000-\u001f\u007f\s]/;

/** 原始请求 seam：只读取 socket/headers 与原始 URL。 */
interface RawRequestLike {
  url?: string;
  socket?: { encrypted?: unknown };
  headers?: Record<string, string | string[] | undefined>;
}

/** CSRF 请求 seam。 */
interface CsrfRequest {
  method?: unknown;
  raw: RawRequestLike;
  headers?: Record<string, unknown>;
  patAuthenticated?: unknown;
  routeOptions?: { config?: { csrf?: unknown } | null } | null;
}

/** Fastify reply seam。 */
interface CsrfReply {
  sent?: unknown;
  header(name: string, value: string): CsrfReply;
  code(status: number): CsrfReply;
  type(value: string): CsrfReply;
  send(payload?: unknown): unknown;
}

/** Fastify 实例 seam：只使用 csrf 插件注册、decorator 调用与 onRequest hook。 */
interface CsrfApp {
  register(plugin: unknown, options: Record<string, unknown>): Promise<unknown>;
  csrfProtection(request: CsrfRequest, reply: CsrfReply, done: (error?: unknown) => void): unknown;
  addHook(
    name: 'onRequest',
    handler: (request: CsrfRequest, reply: CsrfReply) => Promise<unknown>,
  ): unknown;
}

interface RequestAuthority {
  protocol: string;
  host: string;
}

interface FetchSiteState {
  present: boolean;
  value: string;
}

function firstHeaderValue(value: unknown) {
  if (typeof value !== 'string') return '';
  return value.split(',')[0].trim();
}

/** 解析可信请求的 scheme 与 Host；任何不确定都返回 null。 */
function requestAuthority(rawRequest: RawRequestLike): RequestAuthority | null {
  if (!rawRequest) return null;
  const trusted = isTrustedProxyRequest(rawRequest);
  const socketProtocol = rawRequest.socket?.encrypted ? 'https' : 'http';
  const protocol = trusted
    ? firstHeaderValue(rawRequest.headers?.['x-forwarded-proto']) || socketProtocol
    : socketProtocol;
  const host = trusted
    ? firstHeaderValue(rawRequest.headers?.['x-forwarded-host']) || rawRequest.headers?.host
    : rawRequest.headers?.host;
  if (typeof host !== 'string' || !host || CONTROL_PATTERN.test(host)) return null;
  if (!HOST_PATTERN.test(host)) return null;
  if (protocol !== 'http' && protocol !== 'https') return null;
  try {
    const url = new URL(`${protocol}://${host}`);
    if (!AUTHORITY_PATTERN.test(url.host)) return null;
    return { protocol: url.protocol, host: url.host };
  } catch {
    return null;
  }
}

/** Origin 严格解析：单值、无 userinfo/path/query/hash；null/多值/畸形返回 null。 */
export function parseOriginHeader(value: unknown): RequestAuthority | null {
  if (typeof value !== 'string' || !value) return null;
  if (value.includes(',')) return null;
  const text = value.trim();
  if (!text || text === 'null') return null;
  if (text.includes('?') || text.includes('#')) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    if (url.pathname !== '/') return null;
    return { protocol: url.protocol, host: url.host };
  } catch {
    return null;
  }
}

function secFetchSiteOf(rawRequest: RawRequestLike): FetchSiteState {
  const raw = rawRequest?.headers?.['sec-fetch-site'];
  if (raw === undefined) return { present: false, value: '' };
  if (typeof raw !== 'string' || raw.includes(',')) return { present: true, value: '' };
  return { present: true, value: raw.trim() };
}

/** 返回 true 表示同源校验通过。 */
export function isSameOriginRequest(rawRequest: RawRequestLike) {
  const origin = parseOriginHeader(rawRequest?.headers?.origin);
  const sfs = secFetchSiteOf(rawRequest);
  if (sfs.present && !ALLOWED_FETCH_SITES.has(sfs.value)) return false;
  if (!origin) {
    // 无 Origin：仅允许非浏览器客户端/Sec-Fetch-Site 为 none/same-origin。
    if (rawRequest?.headers?.origin !== undefined) return false;
    return true;
  }
  if (sfs.present && sfs.value === 'none') return false;
  const authority = requestAuthority(rawRequest);
  if (!authority) return false;
  return origin.protocol === authority.protocol && origin.host === authority.host;
}

export async function registerCsrf(app: CsrfApp) {
  await app.register(csrf, {
    cookieOpts: { path: '/', sameSite: 'lax', httpOnly: true, signed: false },
  });
  app.addHook('onRequest', async (request, reply) => {
    const method = String(request.method || '').toUpperCase();
    if (READ_METHODS.has(method)) return;
    const pathname = decodePathname(request.raw?.url);
    if (!pathname || !API_V1_PATTERN.test(pathname)) return;
    if (request.routeOptions?.config?.csrf === false) return;
    if (!isSameOriginRequest(request.raw)) {
      sendApiError(reply, request, { status: 403, code: 'csrf_origin_mismatch' });
      return reply;
    }
    // PAT 不是浏览器自动附带凭据：仅跳过 token 校验，Origin/Sec-Fetch-Site 已在上面校验；
    // Cookie 请求不会进入该分支，CSRF 行为逐字不变。
    if (request.patAuthenticated === true) return;
    // 非浏览器请求（无 Origin）不要求 token；浏览器同源写请求必须携带 x-csrf-token。
    if (request.headers.origin === undefined) return;
    try {
      await new Promise<void>((resolve, reject) => {
        app.csrfProtection(request, reply, (error) => (error ? reject(error) : resolve()));
      });
    } catch {
      sendApiError(reply, request, { status: 403, code: 'csrf_origin_mismatch' });
      return reply;
    }
    if (reply.sent) return reply;
  });
}
