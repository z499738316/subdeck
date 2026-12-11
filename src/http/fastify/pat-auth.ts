/*
 * PAT 认证通道（4.7.0，B1/B2 冻结口径）。
 *
 * - 受保护 /api/v1 只要出现 Authorization 头就进入本通道：只接受
 *   `Bearer pat_<48位base62>`；其他形式一律 401，不回落到 Cookie；
 * - 无效/过期/吊销/格式错统一 401，不泄露令牌是否存在；不解析/创建/刷新/清除会话，
 *   不写会话表，不 Set-Cookie；有效 PAT 时 Cookie 被忽略；
 * - 失败桶（每 IP 30/60s）在 DB 查询前判定；成功请求按令牌 600/60s + IP 1200/60s；
 *   429 不更新最后使用、不写业务审计；
 * - 认证成功后再做方法/Cookie-only 判定：403 写 pat.write_denied，不执行 handler；
 * - 数据库查询异常 fail closed 为 500 internal_error；日志只记 name/code/requestId。
 */
import { resolveClientIp } from '../../infra/client-ip.js';
import { isPatToken } from '../../modules/auth/pat/format.js';
import { evaluatePatAccess } from '../../modules/auth/pat/policy.js';
import { createApiError, sendApiError } from './errors.js';
import { writePatDenied } from './pat-audit.js';

const BEARER_PATTERN = /^Bearer[ \t]+(\S+)$/i;
const MAX_AUTHORIZATION_LENGTH = 256;

/** 原始请求 seam：只读取 headers/url/socket/connection（IP 解析与审计路径）。 */
interface RawRequestLike {
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string; [key: symbol]: unknown };
  connection?: { remoteAddress?: string };
}

/** PAT 认证后的身份（写入 request.auth）。 */
interface PatAuthRecord {
  id: unknown;
  name?: unknown;
  permission?: unknown;
}

/** PAT 服务 seam：只要求 authenticate 与 touchLastUsed。 */
interface PatServiceLike {
  authenticate(token: string): PatAuthRecord | null;
  touchLastUsed(id: unknown): unknown;
}

/** 失败/成功限流桶 seam（pat-rate-limit 的实际返回结构）。 */
interface PatLimiterLike {
  isFailureBlocked(ip: string): { count: number; retryAfterSeconds: number } | null;
  recordFailure(ip: string): unknown;
  checkSuccess(
    tokenId: unknown,
    ip: string,
  ): { limited: boolean; retryAfterSeconds: number } | null;
}

/** handlePatRequest 选项 seam（auth guard 透传 pat 选项）。 */
interface HandlePatOptions {
  service?: PatServiceLike | null;
  limiter?: PatLimiterLike | null;
  auditWriter?: { write(entry: Record<string, unknown>): unknown } | null;
  getAdminUsername?: unknown;
  now?: (() => number) | number;
}

/** Fastify 请求 seam（request.auth / patAuthenticated 由 guard 装饰）。 */
interface PatRequest {
  headers?: Record<string, unknown>;
  raw: RawRequestLike;
  method?: unknown;
  routeOptions?: { url?: unknown } | null;
  auth?: { kind?: string; tokenId?: unknown; tokenName?: unknown; permission?: unknown } | null;
  patAuthenticated?: boolean;
  id?: unknown;
}

/** Fastify reply seam。 */
interface PatReply {
  sent?: unknown;
  header(name: string, value: string): PatReply;
  code(status: number): PatReply;
  type(value: string): PatReply;
  send(payload?: unknown): unknown;
}

/** 严格解析：scheme 大小写不敏感；token 不做 trim/解码/归一；多值/超长一律无效。 */
export function parseBearerToken(value: unknown) {
  if (typeof value !== 'string' || value.length > MAX_AUTHORIZATION_LENGTH) return null;
  const match = BEARER_PATTERN.exec(value);
  if (!match) return null;
  return isPatToken(match[1]) ? match[1] : null;
}

function patServiceOf(options: HandlePatOptions): PatServiceLike {
  const service = options?.service;
  if (!service || typeof service.authenticate !== 'function') {
    // 装配缺陷必须 fail closed，不能降级为 401/匿名或回落 Cookie。
    throw createApiError(500, 'internal_error');
  }
  return service;
}

function authenticate(service: PatServiceLike, token: string) {
  try {
    return service.authenticate(token);
  } catch {
    // 不把 DB 故障映射成 401；错误处理器只记录 name/code/requestId。
    throw createApiError(500, 'internal_error');
  }
}

function touchQuietly(service: PatServiceLike, id: unknown) {
  try {
    service.touchLastUsed(id);
  } catch {
    /* 最后使用写失败不影响请求。 */
  }
}

function denyPat(
  request: PatRequest,
  reply: PatReply,
  options: HandlePatOptions,
  service: PatServiceLike,
  auth: PatAuthRecord,
  reason: unknown,
) {
  request.auth = {
    kind: 'pat',
    tokenId: auth.id,
    tokenName: auth.name,
    permission: auth.permission,
  };
  touchQuietly(service, auth.id);
  writePatDenied({ ...options, request, reason });
  sendApiError(reply, request, { status: 403, code: 'forbidden' });
  return reply;
}

function allowPat(request: PatRequest, service: PatServiceLike, auth: PatAuthRecord) {
  request.auth = {
    kind: 'pat',
    tokenId: auth.id,
    tokenName: auth.name,
    permission: auth.permission,
  };
  request.patAuthenticated = true;
  // 认证成功（含随后 403）更新最后使用；401/429 不更新；写失败不阻塞。
  touchQuietly(service, auth.id);
}

/** 已发送响应时返回 reply（调用方必须 return）。 */
export async function handlePatRequest(
  request: PatRequest,
  reply: PatReply,
  options: HandlePatOptions = {},
) {
  const service = patServiceOf(options);
  const limiter = options.limiter;
  const ip = resolveClientIp(request.raw);
  const blocked = limiter?.isFailureBlocked(ip);
  if (blocked) {
    sendApiError(reply, request, {
      status: 429,
      code: 'rate_limited',
      retryAfter: blocked.retryAfterSeconds,
    });
    return reply;
  }
  const token = parseBearerToken(request.headers.authorization);
  if (!token) {
    limiter?.recordFailure(ip);
    sendApiError(reply, request, { status: 401, code: 'unauthorized' });
    return reply;
  }
  const auth = authenticate(service, token);
  if (!auth) {
    limiter?.recordFailure(ip);
    sendApiError(reply, request, { status: 401, code: 'unauthorized' });
    return reply;
  }
  const limited = limiter?.checkSuccess(auth.id, ip);
  if (limited?.limited) {
    sendApiError(reply, request, {
      status: 429,
      code: 'rate_limited',
      retryAfter: limited.retryAfterSeconds,
    });
    return reply;
  }
  const verdict: { allowed: boolean; reason?: string } = evaluatePatAccess({
    permission: auth.permission,
    method: request.method,
    routeUrl: request.routeOptions?.url,
  });
  if (!verdict.allowed) return denyPat(request, reply, options, service, auth, verdict.reason);
  allowPat(request, service, auth);
  return undefined;
}
