/*
 * 外部 MCP 审计写入（Phase 4 批 7 / F9，§4.7 / R-23…R-25）：
 * - 4 动作严格 detail 白名单（无参数值/结果正文/URL/host/header/env/token/密文）；
 * - 审计写失败 catch + 告警（不含值），不阻断调用/响应；无 audit writer 安全跳过。
 */
import {
  EXTERNAL_AUDIT_ACTIONS,
  EXTERNAL_AUDIT_DURATION_MAX,
  type ExternalCalledErrorCode,
  type ExternalDeniedReason,
} from '../../../shared/external-mcp/constants.js';
import { clampArgumentBytes, clampArgumentCount } from '../../../shared/external-mcp/text.js';
import type { AuditWriter } from '../runtime/store.js';

export interface ExternalAuditActor {
  username: string;
  ip?: string;
  requestId?: string;
}

export interface CalledAuditInput {
  audit?: AuditWriter;
  warn?: (message: string, fields?: Record<string, unknown>) => void;
  runId: number;
  startedBy: string;
}

export function clampDuration(durationMs: number): number {
  if (!Number.isFinite(durationMs)) return 0;
  return Math.min(EXTERNAL_AUDIT_DURATION_MAX, Math.max(0, Math.round(durationMs)));
}

function writeAuditSafe(
  audit: AuditWriter | undefined,
  warn: ((message: string, fields?: Record<string, unknown>) => void) | undefined,
  entry: Parameters<AuditWriter['write']>[0],
): void {
  if (!audit) return;
  try {
    audit.write(entry);
  } catch {
    try {
      warn?.('ai.external_mcp 审计写入失败', {
        action: entry.action,
        targetId: entry.targetId ?? 0,
      });
    } catch {
      /* 告警失败不阻断调用 */
    }
  }
}

export function writeExternalRunAudit(
  input: CalledAuditInput,
  action: string,
  detail: Record<string, unknown>,
): void {
  writeAuditSafe(input.audit, input.warn, {
    action,
    targetType: 'ai_run',
    targetId: input.runId,
    targetName: `运行 #${input.runId}`,
    detail,
    username: input.startedBy,
  });
}

export function writeExternalGrantAudit(
  audit: AuditWriter | undefined,
  warn: ((message: string, fields?: Record<string, unknown>) => void) | undefined,
  input: {
    agentId: number;
    agentName: string;
    detail: Record<string, unknown>;
    actor: ExternalAuditActor;
  },
): void {
  writeAuditSafe(audit, warn, {
    action: EXTERNAL_AUDIT_ACTIONS.grant_updated,
    targetType: 'ai_agent',
    targetId: input.agentId,
    targetName: input.agentName,
    detail: input.detail,
    username: input.actor.username,
    ip: input.actor.ip ?? '',
    requestId: input.actor.requestId ?? '',
  });
}

export interface ExternalCallBaseDetail {
  runId: number;
  agentId: number;
  agentName: string;
  serverId: number;
  serverName: string;
  workbenchToolName: string;
  externalToolName: string;
  argumentKeys: string[];
  argumentCount: number;
  argumentBytes: number;
}

/** called detail：成功省略 errorCode；失败带固定 errorCode。 */
export function buildCalledDetail(input: {
  base: ExternalCallBaseDetail;
  resultChars: number;
  truncated: boolean;
  status: 'ok' | 'failed';
  errorCode?: ExternalCalledErrorCode;
  durationMs: number;
}): Record<string, unknown> {
  const { base } = input;
  const detail: Record<string, unknown> = {
    runId: base.runId,
    agentId: base.agentId,
    agentName: base.agentName,
    serverId: base.serverId,
    serverName: base.serverName,
    workbenchToolName: base.workbenchToolName,
    externalToolName: base.externalToolName,
    argumentKeys: base.argumentKeys,
    argumentCount: clampArgumentCount(base.argumentCount),
    argumentBytes: clampArgumentBytes(base.argumentBytes),
    resultChars: input.resultChars,
    truncated: input.truncated,
    status: input.status,
    durationMs: clampDuration(input.durationMs),
  };
  if (input.status === 'failed' && input.errorCode !== undefined) {
    detail.errorCode = input.errorCode;
  }
  return detail;
}

export interface DeniedDetailInput {
  runId?: number;
  agentId?: number;
  agentName?: string;
  serverId?: number;
  serverName?: string;
  workbenchToolName: string;
  externalToolName?: string;
  reason: ExternalDeniedReason;
  argumentKeys?: string[];
  argumentCount?: number;
  argumentBytes?: number;
}

/** denied detail 白名单：可选键仅在提供时出现。 */
export function buildDeniedDetail(input: DeniedDetailInput): Record<string, unknown> {
  const detail: Record<string, unknown> = {};
  if (input.runId !== undefined) detail.runId = input.runId;
  if (input.agentId !== undefined) detail.agentId = input.agentId;
  if (input.agentName !== undefined) detail.agentName = input.agentName;
  if (input.serverId !== undefined) detail.serverId = input.serverId;
  if (input.serverName !== undefined) detail.serverName = input.serverName;
  detail.workbenchToolName = input.workbenchToolName;
  if (input.externalToolName !== undefined) detail.externalToolName = input.externalToolName;
  detail.reason = input.reason;
  if (input.argumentKeys !== undefined) detail.argumentKeys = input.argumentKeys;
  if (input.argumentCount !== undefined)
    detail.argumentCount = clampArgumentCount(input.argumentCount);
  if (input.argumentBytes !== undefined)
    detail.argumentBytes = clampArgumentBytes(input.argumentBytes);
  return detail;
}

/** rate_limited detail 白名单。 */
export function buildRateLimitedDetail(input: {
  runId: number;
  agentId: number;
  agentName: string;
  serverId: number;
  serverName: string;
  workbenchToolName: string;
  externalToolName: string;
  scope: 'agent_tool' | 'agent_window';
  limit: number;
  retryAfter: number;
  argumentKeys?: string[];
  argumentCount?: number;
  argumentBytes?: number;
}): Record<string, unknown> {
  const detail: Record<string, unknown> = {
    runId: input.runId,
    agentId: input.agentId,
    agentName: input.agentName,
    serverId: input.serverId,
    serverName: input.serverName,
    workbenchToolName: input.workbenchToolName,
    externalToolName: input.externalToolName,
    scope: input.scope,
    limit: input.limit,
    retryAfter: Math.min(60, Math.max(1, Math.round(input.retryAfter))),
  };
  if (input.argumentKeys !== undefined) detail.argumentKeys = input.argumentKeys;
  if (input.argumentCount !== undefined)
    detail.argumentCount = clampArgumentCount(input.argumentCount);
  if (input.argumentBytes !== undefined)
    detail.argumentBytes = clampArgumentBytes(input.argumentBytes);
  return detail;
}
