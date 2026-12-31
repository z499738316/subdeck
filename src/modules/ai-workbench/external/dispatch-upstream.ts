/*
 * 外部 MCP 分发链上游调用（Phase 4 批 7）：调用窄端口、attempted=false 删行拒绝、
 * 失败写 called 审计并抛固定失败码；成功返回 result+meta 交由运行时预截断/信封。
 */
import type { ExternalCalledErrorCode } from '../../../shared/external-mcp/constants.js';
import type { ExternalArgumentMeta } from '../../../shared/external-mcp/text.js';
import { ToolDispatchError, type ToolDispatchInput } from '../tools/types.js';
import { EXTERNAL_AUDIT_ACTIONS } from '../../../shared/external-mcp/constants.js';
import type { AuditWriter } from '../runtime/store.js';
import { buildCalledDetail, writeExternalRunAudit, type ExternalCallBaseDetail } from './audit.js';
import {
  deleteGrant,
  listServerGrants,
  rejectUnavailable,
  toolDisplayName,
  type DispatchState,
  type ExternalDispatchDeps,
} from './dispatch-support.js';
import type { EvaluatedExternalTool } from './evaluate.js';
import type { ExternalRawOutcome } from './types.js';

function baseDetailOf(
  state: DispatchState,
  serverId: number,
  serverName: string,
  tool: EvaluatedExternalTool,
  argsMeta: ExternalArgumentMeta,
): ExternalCallBaseDetail {
  return {
    runId: state.runId,
    agentId: state.agentId,
    agentName: state.agentName,
    serverId,
    serverName,
    workbenchToolName: state.workbenchToolName,
    externalToolName: toolDisplayName(tool),
    argumentKeys: argsMeta.argumentKeys,
    argumentCount: argsMeta.argumentCount,
    argumentBytes: argsMeta.argumentBytes,
  };
}

function mapAttemptFailure(code: ExternalCalledErrorCode): {
  failure: 'timeout' | 'execution_failed' | 'closed';
  errorCode: ExternalCalledErrorCode;
} {
  if (code === 'timeout') return { failure: 'timeout', errorCode: 'timeout' };
  if (code === 'result_blocked') return { failure: 'closed', errorCode: 'result_blocked' };
  return { failure: 'execution_failed', errorCode: code };
}

function auditWriterOf(
  deps: ExternalDispatchDeps,
  state: DispatchState,
): {
  audit?: AuditWriter;
  warn?: (message: string, fields?: Record<string, unknown>) => void;
  runId: number;
  startedBy: string;
} {
  return { audit: deps.audit, warn: deps.warn, runId: state.runId, startedBy: state.startedBy };
}

function dropUnavailableGrants(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  serverId: number,
  tool: EvaluatedExternalTool,
): void {
  const grants = listServerGrants(deps, state, serverId).filter(
    (row) => row.tool_name === tool.toolName,
  );
  for (const grant of grants) deleteGrant(deps, state, grant);
}

function throwAttemptFailure(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  base: ExternalCallBaseDetail,
  code: ExternalCalledErrorCode,
  durationMs: number,
): never {
  const mapped = mapAttemptFailure(code);
  const detail = buildCalledDetail({
    base,
    resultChars: 0,
    truncated: false,
    status: 'failed',
    errorCode: mapped.errorCode,
    durationMs,
  });
  writeExternalRunAudit(auditWriterOf(deps, state), EXTERNAL_AUDIT_ACTIONS.called, detail);
  throw new ToolDispatchError(mapped.failure, '工具调用失败');
}

function outcomeMetaOf(
  state: DispatchState,
  serverId: number,
  serverName: string,
  tool: EvaluatedExternalTool,
  argsMeta: ExternalArgumentMeta,
) {
  return {
    runId: state.runId,
    startedBy: state.startedBy,
    agentId: state.agentId,
    agentName: state.agentName,
    serverId,
    serverName,
    workbenchToolName: state.workbenchToolName,
    externalToolName: toolDisplayName(tool),
    callName: tool.callName,
    argumentKeys: argsMeta.argumentKeys,
    argumentCount: argsMeta.argumentCount,
    argumentBytes: argsMeta.argumentBytes,
    startedAt: state.startedAt,
  };
}

export async function callUpstreamExternal(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  input: ToolDispatchInput,
  tool: EvaluatedExternalTool,
  serverId: number,
  serverName: string,
  argsMeta: ExternalArgumentMeta,
): Promise<ExternalRawOutcome> {
  const outcome = await deps.port.callTool({
    serverId,
    callName: tool.callName,
    args: input.args,
    timeoutMs: input.timeoutMs,
    signal: input.signal,
  });
  const durationMs = (deps.clock ?? Date.now)() - state.startedAt;
  if (!outcome.attempted) {
    dropUnavailableGrants(deps, state, serverId, tool);
    rejectUnavailable(deps, state, input, {
      reason: 'unavailable',
      serverId,
      serverName,
      externalToolName: toolDisplayName(tool),
    });
  }
  const base = baseDetailOf(state, serverId, serverName, tool, argsMeta);
  if (!outcome.ok) {
    throwAttemptFailure(deps, state, base, outcome.code, durationMs);
  }
  return {
    result: outcome.result,
    meta: outcomeMetaOf(state, serverId, serverName, tool, argsMeta),
  };
}
