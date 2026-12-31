/*
 * 外部 MCP 分发链（Phase 4 批 7 / F9，Q-09/Q-10/R-19）：
 * 固定顺序：解析映射名 → 触发器/来源检查（trigger_run 先于授权）→ 允许清单/授权 →
 * 实时合成资格复核（含双指纹/只读/服务器/开关/缓存/schema/名称/多候选；unavailable/
 * not_readonly/tool_changed 同次删除授权行）→ 限流 → 参数校验 → 上游调用。
 * 拒绝/限流/上游失败审计在对应时机恰写 1 条；成功调用返回 {result, meta} 由运行时
 * 完成预截断/信封后写 called ok 或 called failed result_blocked。
 */
import { ToolDispatchError, type ToolDispatchInput } from '../tools/types.js';
import { parseWorkbenchToolName } from '../../../shared/external-mcp/naming.js';
import type { EvaluatedExternalTool } from './evaluate.js';
import type { ExternalRawOutcome } from './types.js';
import {
  argsMetaOf,
  checkEligibility,
  deleteGrant,
  deniedAudit,
  evaluatedServerTools,
  initialState,
  listServerGrants,
  rejectNotInPolicy,
  rejectRateLimited,
  rejectTriggerRun,
  rejectUnavailable,
  resolveTarget,
  serverContext,
  toolDisplayName,
  type DispatchState,
  type ExternalDispatchDeps,
} from './dispatch-support.js';
import { callUpstreamExternal } from './dispatch-upstream.js';
import { validateExternalToolArgs } from './validate-args.js';

export type { ExternalDispatchDeps } from './dispatch-support.js';

interface AccessInfo {
  serverId: number;
  serverInfo: ReturnType<typeof serverContext>;
}

function assertAccess(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  input: ToolDispatchInput,
  parsed: ReturnType<typeof parseWorkbenchToolName>,
  serverSeed: ReturnType<typeof serverContext>,
): AccessInfo {
  const privileged =
    state.run !== undefined &&
    state.run.source === 'conversation' &&
    state.run.conversation_id !== null;
  if (!privileged) {
    rejectTriggerRun(deps, state, input, parsed?.serverId, serverSeed.serverName);
  }
  if (!parsed) rejectNotInPolicy(deps, state, input);
  const serverId = parsed.serverId;
  const serverInfo = serverContext(deps, serverId);
  if (!input.allowedTools.includes(input.toolName)) {
    rejectNotInPolicy(deps, state, input, { serverId, serverName: serverInfo.serverName });
  }
  if (!state.agent || !state.agentEnabled) {
    rejectNotInPolicy(deps, state, input, { serverId, serverName: serverInfo.serverName });
  }
  return { serverId, serverInfo };
}

function resolveAuthorizedTool(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  input: ToolDispatchInput,
  access: AccessInfo,
): EvaluatedExternalTool {
  const { serverId, serverInfo } = access;
  const grants = listServerGrants(deps, state, serverId);
  const evaluated = evaluatedServerTools(deps, serverId, serverInfo.server);
  const resolved = resolveTarget(deps, serverId, input.toolName, grants, evaluated);
  if (resolved.matches.length === 0) {
    rejectNotInPolicy(deps, state, input, { serverId, serverName: serverInfo.serverName });
  }
  if (resolved.matches.length > 1 || resolved.evaluatedMatches.length > 1) {
    for (const grant of resolved.matches) deleteGrant(deps, state, grant);
    rejectUnavailable(deps, state, input, {
      reason: 'unavailable',
      serverId,
      serverName: serverInfo.serverName,
    });
  }
  const targetGrant = resolved.matches[0];
  const evaluatedTool = evaluated.find((tool) => tool.toolName === targetGrant.tool_name);
  return checkEligibility(
    deps,
    state,
    input,
    { grant: targetGrant, tool: evaluatedTool },
    serverId,
    serverInfo.serverName,
  );
}

function validateOrDeny(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  input: ToolDispatchInput,
  tool: EvaluatedExternalTool,
  serverId: number,
  serverName: string,
  argsMeta: ReturnType<typeof argsMetaOf>,
): void {
  const argsRecord =
    input.args && typeof input.args === 'object' && !Array.isArray(input.args)
      ? (input.args as Record<string, unknown>)
      : (input.args as unknown as Record<string, unknown>);
  const argError = validateExternalToolArgs(tool.schema ?? {}, tool.callName, argsRecord);
  if (argError === null) return;
  deniedAudit(deps, state, input, {
    reason: 'invalid_args',
    serverId,
    serverName,
    externalToolName: toolDisplayName(tool),
    argsMeta,
  });
  throw new ToolDispatchError('invalid_args', '参数不符合工具入参要求');
}

export async function dispatchExternalTool(
  deps: ExternalDispatchDeps,
  input: ToolDispatchInput,
): Promise<ExternalRawOutcome> {
  const state = initialState(deps, input);
  const parsed = parseWorkbenchToolName(input.toolName);
  const serverSeed = serverContext(deps, parsed?.serverId);
  const access = assertAccess(deps, state, input, parsed, serverSeed);
  const tool = resolveAuthorizedTool(deps, state, input, access);
  const serverName = access.serverInfo.serverName ?? `服务器 ${access.serverId}`;
  const argsMeta = argsMetaOf(input);
  const decision = deps.limiter.checkAndConsume(state.agentId, input.toolName);
  if (!decision.ok) {
    rejectRateLimited(deps, state, tool, access.serverId, serverName, decision, argsMeta);
  }
  if (input.signal.aborted) throw new Error('aborted');
  validateOrDeny(deps, state, input, tool, access.serverId, serverName, argsMeta);
  return callUpstreamExternal(deps, state, input, tool, access.serverId, serverName, argsMeta);
}
