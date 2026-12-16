/*
 * B5b MCP 网关审计（注入 auditWriter）：只写 mcp.call / mcp.denied / mcp.rate_limited。
 * detail 只含端点类型/ID、Token ID/前缀、工具名、参数键名、状态/耗时/错误码；
 * 不写 Token 明文/哈希、完整参数、上游 URL/host/Authorization。
 * 服务工厂只绑定 auditWriter，记录构造在模块顶层复用。
 */
import { auditName, clampText, sanitizeToolName, sanitizeUpstreamMessage } from '../text.js';
import type { McpEndpoint } from './paths.js';

/** 审计请求上下文（Token 只读视图，绝不导出明文）。 */
export interface AuditContext {
  endpoint?: McpEndpoint | null;
  token?: { id?: unknown; name?: unknown; token_prefix?: unknown } | null;
  ip?: unknown;
  userAgent?: unknown;
  requestId?: unknown;
}

/** 审计 detail（只允许白名单键名，不记录参数值）。 */
export interface AuditDetail {
  keys?: string[];
  error?: unknown;
  mcp?: unknown;
  memberSlug?: unknown;
  tool?: unknown;
  upstreamTool?: unknown;
  reason?: unknown;
  method?: unknown;
  scope?: unknown;
  retryAfter?: unknown;
  limit?: unknown;
  transport?: unknown;
  status?: unknown;
  errorCode?: unknown;
  durationMs?: unknown;
  truncated?: unknown;
}

/** 注入的审计写入端口（组合根 auditWriter）。 */
export interface AuditWriter {
  write(record: unknown): void;
}

/** 网关审计服务（call/denied/rateLimited）。 */
export interface GatewayAuditService {
  call(ctx: AuditContext, detail?: AuditDetail): void;
  denied(ctx: AuditContext, detail?: AuditDetail): void;
  rateLimited(ctx: AuditContext, detail?: AuditDetail): void;
}

export function describeArgsForAudit(args: { [key: string]: unknown } | null) {
  const value = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  return {
    keys: Object.keys(value)
      .slice(0, 12)
      .map((key) => clampText(key, 64)),
  };
}

function baseDetail(ctx: AuditContext, extra: { [key: string]: unknown } = {}) {
  return {
    endpointType: ctx.endpoint?.type || '',
    endpointId: ctx.endpoint?.id ?? 0,
    endpointSlug: auditName(ctx.endpoint?.slug || ''),
    token: auditName(ctx.token?.name || ''),
    tokenId: ctx.token?.id ?? 0,
    tokenPrefix: clampText(ctx.token?.token_prefix || '', 12),
    ...extra,
  };
}

function writeAudit(auditWriter: AuditWriter | null, record: unknown) {
  if (!auditWriter || typeof auditWriter.write !== 'function') return;
  try {
    auditWriter.write(record);
  } catch {
    /* 审计失败不影响响应 */
  }
}

function callRecord(ctx: AuditContext, detail: AuditDetail = {}) {
  return {
    action: 'mcp.call',
    targetType: 'mcp',
    targetId: ctx.endpoint?.id ?? 0,
    targetName: auditName(ctx.endpoint?.slug || ''),
    detail: baseDetail(ctx, {
      ...detail,
      mcp: auditName(detail.mcp || ''),
      memberSlug: clampText(detail.memberSlug || '', 64),
      tool: sanitizeToolName(detail.tool || ''),
      upstreamTool: sanitizeToolName(detail.upstreamTool || ''),
      error: sanitizeUpstreamMessage(detail.error || ''),
    }),
    username: `mcp:${ctx.token?.id ?? 0}`,
    ip: ctx.ip || '',
    userAgent: ctx.userAgent || '',
    requestId: ctx.requestId || '',
  };
}

function deniedRecord(ctx: AuditContext, detail: AuditDetail = {}) {
  return {
    action: 'mcp.denied',
    targetType: 'mcp',
    targetId: ctx.endpoint?.id ?? 0,
    targetName: auditName(ctx.endpoint?.slug || 'unknown'),
    detail: baseDetail(ctx, {
      ...detail,
      mcp: auditName(detail.mcp || ''),
      memberSlug: clampText(detail.memberSlug || '', 64),
      tool: sanitizeToolName(detail.tool || ''),
      upstreamTool: sanitizeToolName(detail.upstreamTool || ''),
      reason: clampText(detail.reason || '', 64),
      method: clampText(detail.method || '', 16),
    }),
    username: `mcp:${ctx.token?.id ?? 0}`,
    ip: ctx.ip || '',
    userAgent: ctx.userAgent || '',
    requestId: ctx.requestId || '',
  };
}

function rateLimitedRecord(ctx: AuditContext, detail: AuditDetail = {}) {
  return {
    action: 'mcp.rate_limited',
    targetType: 'mcp',
    targetId: ctx.endpoint?.id ?? 0,
    targetName: auditName(ctx.endpoint?.slug || ''),
    detail: baseDetail(ctx, {
      ...detail,
      mcp: auditName(detail.mcp || ''),
      memberSlug: clampText(detail.memberSlug || '', 64),
      scope: clampText(detail.scope || '', 16),
      tool: sanitizeToolName(detail.tool || ''),
      upstreamTool: sanitizeToolName(detail.upstreamTool || ''),
      retryAfter: Number(detail.retryAfter) || 0,
      ...(detail.limit === undefined ? {} : { limit: Number(detail.limit) || 0 }),
    }),
    username: `mcp:${ctx.token?.id ?? 0}`,
    ip: ctx.ip || '',
    userAgent: ctx.userAgent || '',
    requestId: ctx.requestId || '',
  };
}

export function createGatewayAudit({
  auditWriter = null,
}: { auditWriter?: AuditWriter | null } = {}) {
  return {
    call: (ctx: AuditContext, detail: AuditDetail = {}) =>
      writeAudit(auditWriter, callRecord(ctx, detail)),
    denied: (ctx: AuditContext, detail: AuditDetail = {}) =>
      writeAudit(auditWriter, deniedRecord(ctx, detail)),
    rateLimited: (ctx: AuditContext, detail: AuditDetail = {}) =>
      writeAudit(auditWriter, rateLimitedRecord(ctx, detail)),
  };
}
