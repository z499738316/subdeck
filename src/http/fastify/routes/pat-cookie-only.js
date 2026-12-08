/*
 * PAT handler 级 Cookie-only 二次断言（安全返工 S-01/S-04/S-06）。
 *
 * 路由级策略只能看到方法与路径；由 body/query 决定的凭据写入或明文导出必须在
 * handler 内拒绝：统一写 pat.write_denied（reason=cookie_only，受 60 秒节流），
 * 返回 403 且不执行后续业务/写库逻辑。仅作用于 PAT；Cookie 会话行为不变。
 */
import { createApiError } from '../errors.js';
import { writePatDenied } from '../pat-audit.js';
import { adminUsername } from './audit-helper.js';

export function isPatRequest(request) {
  return request?.auth?.kind === 'pat';
}

export function hasBodyField(request, field) {
  const body = request?.body;
  return Boolean(body) && typeof body === 'object' && Object.hasOwn(body, field);
}

export function hasAnyBodyField(request, fields) {
  return fields.some((field) => hasBodyField(request, field));
}

export async function denyPatCookieOnly(context, request) {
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
export async function denyPatRequest(context, request) {
  if (!isPatRequest(request)) return;
  await denyPatCookieOnly(context, request);
}

/** PAT 提交任一敏感 body 字段（如 accessToken/clearAccessToken）时 403。 */
export async function denyPatBodyFields(context, request, fields) {
  if (!isPatRequest(request) || !hasAnyBodyField(request, fields)) return;
  await denyPatCookieOnly(context, request);
}

/** PAT 带 true 的敏感 query 开关（如 MCP export plaintext=true）时 403。 */
export async function denyPatQueryFlag(context, request, flag) {
  if (!isPatRequest(request) || request.query?.[flag] !== true) return;
  await denyPatCookieOnly(context, request);
}
