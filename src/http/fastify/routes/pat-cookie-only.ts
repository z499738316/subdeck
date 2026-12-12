/*
 * PAT handler 级 Cookie-only 二次断言（安全返工 S-01/S-04/S-06）。
 *
 * 路由级策略只能看到方法与路径；由 body/query 决定的凭据写入或明文导出必须在
 * handler 内拒绝：统一写 pat.write_denied（reason=cookie_only，受 60 秒节流），
 * 返回 403 且不执行后续业务/写库逻辑。仅作用于 PAT；Cookie 会话行为不变。
 * 06-decision-03 S-01 另增“只读拒绝”兜底：读写 PAT 放行、只读 PAT 403
 * （reason=readonly），与 Cookie-only 区分。
 */
import { createApiError } from '../errors.js';
import { writePatDenied } from '../pat-audit.js';
import { adminUsername } from './audit-helper.js';

/** Fastify 请求 seam：本文件只读取 PAT 判定所需成员（运行期由 Fastify 注入）。 */
interface PatRequest {
  auth?: { kind?: unknown; permission?: unknown };
  body?: unknown;
  query?: Record<string, unknown>;
}

/**
 * 审计上下文 seam：只声明审计写入与管理员账号来源（由组合根注入）。
 * `b5b`/`services` 为结构占位：不同注册入口传入的组合根上下文至少携带其一，
 * 仅用于结构匹配（运行期不读取）。
 */
interface PatContext {
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
  b5b?: unknown;
  services?: unknown;
}

export function isPatRequest(request: PatRequest) {
  return request?.auth?.kind === 'pat';
}

export function hasBodyField(request: PatRequest, field: string) {
  const body = request?.body;
  // typeof 已排除原始值；body !== null 与 base 的 Boolean(body) 对 null/undefined 等价。
  return typeof body === 'object' && body !== null && Object.hasOwn(body, field);
}

export function hasAnyBodyField(request: PatRequest, fields: ReadonlyArray<string>) {
  return fields.some((field) => hasBodyField(request, field));
}

export async function denyPatCookieOnly(context: PatContext, request: PatRequest) {
  const username = await adminUsername(context);
  writePatDenied({
    auditWriter: context?.auditWriter,
    getAdminUsername: () => username,
    request,
    reason: 'cookie_only',
  });
  throw createApiError(403, 'forbidden');
}

/**
 * Cookie-only 路由的 handler 级兜底（S-09）：PAT 一律 403。
 * 用于会触发上游刷新/spawn 的端点，确保即使路由级策略漏配也在副作用之前拒绝。
 */
export async function denyPatRequest(context: PatContext, request: PatRequest) {
  if (!isPatRequest(request)) return;
  await denyPatCookieOnly(context, request);
}

/**
 * 只读拒绝路由的 handler 级兜底（S-01）：读写 PAT 放行，只读 PAT 403。
 * 用于方法为 GET/HEAD、但不能沿用“只读 PAT 可读”的敏感聚合导出。
 */
export async function denyPatReadOnlyRequest(context: PatContext, request: PatRequest) {
  if (!isPatRequest(request)) return;
  if (request.auth?.permission === 'readwrite') return;
  const username = await adminUsername(context);
  writePatDenied({
    auditWriter: context?.auditWriter,
    getAdminUsername: () => username,
    request,
    reason: 'readonly',
  });
  throw createApiError(403, 'forbidden');
}

/** PAT 提交任一敏感 body 字段（如 accessToken/clearAccessToken）时 403。 */
export async function denyPatBodyFields(
  context: PatContext,
  request: PatRequest,
  fields: ReadonlyArray<string>,
) {
  if (!isPatRequest(request) || !hasAnyBodyField(request, fields)) return;
  await denyPatCookieOnly(context, request);
}

/** PAT 带 true 的敏感 query 开关（如 MCP export plaintext=true）时 403。 */
export async function denyPatQueryFlag(context: PatContext, request: PatRequest, flag: string) {
  if (!isPatRequest(request) || request.query?.[flag] !== true) return;
  await denyPatCookieOnly(context, request);
}
