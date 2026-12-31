/*
 * 外部 MCP 分发链共享上下文（Phase 4 批 7）：状态装载、拒绝审计、目标解析与资格复核。
 * 本文件只做 DB 读取与审计，不发起网络调用、不触碰 MCP 配置密文。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { ExternalMcpPort } from '../../../shared/external-mcp/port.js';
import {
  EXTERNAL_AUDIT_ACTIONS,
  EXTERNAL_FAILURE_TEXT,
  EXTERNAL_WORKBENCH_NAME_MAX,
  type ExternalDeniedReason,
} from '../../../shared/external-mcp/constants.js';
import { workbenchToolName } from '../../../shared/external-mcp/naming.js';
import {
  cleanExternalName,
  collectArgumentMeta,
  type ExternalArgumentMeta,
} from '../../../shared/external-mcp/text.js';
import { ToolDispatchError, type ToolDispatchInput } from '../tools/types.js';
import type { AuditWriter } from '../runtime/store.js';
import { buildDeniedDetail, buildRateLimitedDetail, writeExternalRunAudit } from './audit.js';
import { evaluateServerTools, type EvaluatedExternalTool } from './evaluate.js';
import { deleteGrantRow, listGrantRows, type ExternalGrantRow } from './grants-store.js';
import type { ExternalRateLimiter } from './rate-limit.js';

export interface RunRowLite {
  id: number;
  agent_id: number;
  started_by: string;
  source: string;
  conversation_id: number | null;
}

export interface AgentRowLite {
  id: number;
  name: string;
  enabled: number;
}

export interface ExternalDispatchDeps {
  db: PlatformDatabase;
  port: ExternalMcpPort;
  limiter: ExternalRateLimiter;
  reservedNames: ReadonlySet<string>;
  audit?: AuditWriter;
  warn?: (message: string, fields?: Record<string, unknown>) => void;
  clock?: () => number;
}

export interface DispatchState {
  run: RunRowLite | undefined;
  agent: AgentRowLite | undefined;
  runId: number;
  startedBy: string;
  agentId: number;
  agentName: string;
  agentEnabled: boolean;
  workbenchToolName: string;
  startedAt: number;
}

function cleanWorkbenchName(name: unknown): string {
  return cleanExternalName(name, EXTERNAL_WORKBENCH_NAME_MAX, '外部工具');
}

function cleanAgentName(name: unknown): string {
  return cleanExternalName(name, 80, '');
}

export function initialState(deps: ExternalDispatchDeps, input: ToolDispatchInput): DispatchState {
  const run = deps.db
    .prepare(
      'SELECT id, agent_id, started_by, source, conversation_id FROM ai_workbench_runs WHERE id = ?',
    )
    .get(input.context.runId) as RunRowLite | undefined;
  const agent = run
    ? (deps.db
        .prepare('SELECT id, name, enabled FROM ai_workbench_agents WHERE id = ?')
        .get(run.agent_id) as AgentRowLite | undefined)
    : undefined;
  return {
    run,
    agent,
    runId: input.context.runId,
    startedBy: run?.started_by ?? input.context.actor ?? '',
    agentId: agent ? Number(agent.id) : run ? Number(run.agent_id) : 0,
    agentName: cleanAgentName(agent?.name ?? ''),
    agentEnabled: Number(agent?.enabled) === 1,
    workbenchToolName: cleanWorkbenchName(input.toolName),
    startedAt: (deps.clock ?? Date.now)(),
  };
}

export function argsMetaOf(input: ToolDispatchInput): ExternalArgumentMeta {
  const rawText =
    typeof input.rawArgsText === 'string' ? input.rawArgsText : JSON.stringify(input.args ?? {});
  return collectArgumentMeta(input.args, rawText);
}

export function serverContext(
  deps: ExternalDispatchDeps,
  serverId: number | undefined,
): { serverName: string | undefined; server: ReturnType<ExternalMcpPort['getServer']> } {
  if (serverId === undefined) return { serverName: undefined, server: null };
  const server = deps.port.getServer(serverId);
  if (!server) return { serverName: undefined, server: null };
  return {
    server,
    serverName: cleanExternalName(server.name, 60, `服务器 ${server.serverId}`),
  };
}

export function deniedAudit(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  input: ToolDispatchInput,
  opts: {
    reason: ExternalDeniedReason;
    serverId?: number;
    serverName?: string;
    externalToolName?: string;
    argsMeta?: ExternalArgumentMeta;
    requireArgs?: boolean;
  },
): void {
  const meta = opts.argsMeta ?? (opts.requireArgs ? argsMetaOf(input) : undefined);
  const detail = buildDeniedDetail({
    runId: state.runId,
    agentId: state.agentId,
    agentName: state.agentName,
    serverId: opts.serverId,
    serverName: opts.serverName,
    workbenchToolName: state.workbenchToolName,
    externalToolName: opts.externalToolName,
    reason: opts.reason,
    ...(meta
      ? {
          argumentKeys: meta.argumentKeys,
          argumentCount: meta.argumentCount,
          argumentBytes: meta.argumentBytes,
        }
      : {}),
  });
  writeExternalRunAudit(
    { audit: deps.audit, warn: deps.warn, runId: state.runId, startedBy: state.startedBy },
    EXTERNAL_AUDIT_ACTIONS.denied,
    detail,
  );
}

export function rejectNotInPolicy(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  input: ToolDispatchInput,
  opts: { serverId?: number; serverName?: string; externalToolName?: string } = {},
): never {
  deniedAudit(deps, state, input, { reason: 'not_in_policy', ...opts });
  throw new ToolDispatchError('not_in_policy', '工具不在当前角色可用范围内');
}

export function rejectTriggerRun(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  input: ToolDispatchInput,
  serverId?: number,
  serverName?: string,
): never {
  deniedAudit(deps, state, input, { reason: 'trigger_run', serverId, serverName });
  throw new ToolDispatchError('not_in_policy', '无人值守运行不可调用该工具');
}

export function rejectUnavailable(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  input: ToolDispatchInput,
  args: {
    reason: 'unavailable' | 'tool_changed' | 'not_readonly';
    serverId?: number;
    serverName?: string;
    externalToolName?: string;
  },
): never {
  deniedAudit(deps, state, input, args);
  if (args.reason === 'not_readonly') {
    throw new ToolDispatchError(
      'external_not_readonly',
      EXTERNAL_FAILURE_TEXT.external_not_readonly,
    );
  }
  throw new ToolDispatchError('external_unavailable', EXTERNAL_FAILURE_TEXT.external_unavailable);
}

export interface ResolvedTarget {
  matches: ExternalGrantRow[];
  evaluatedMatches: EvaluatedExternalTool[];
}

function fallbackWorkbenchName(
  deps: ExternalDispatchDeps,
  serverId: number,
  toolName: string,
): string | null {
  const result = workbenchToolName(serverId, toolName, toolName, deps.reservedNames);
  return result.ok ? result.workbenchName : null;
}

export function resolveTarget(
  deps: ExternalDispatchDeps,
  serverId: number,
  workbenchName: string,
  grants: ExternalGrantRow[],
  evaluated: EvaluatedExternalTool[],
): ResolvedTarget {
  const evaluatedByTool = new Map(
    evaluated.map((tool): [string, EvaluatedExternalTool] => [tool.toolName, tool]),
  );
  const evaluatedMatches = evaluated.filter((tool) => tool.workbenchName === workbenchName);
  const matches = grants.filter((grant) => {
    const tool = evaluatedByTool.get(grant.tool_name);
    if (tool) return tool.workbenchName === workbenchName;
    return fallbackWorkbenchName(deps, serverId, grant.tool_name) === workbenchName;
  });
  return { matches, evaluatedMatches };
}

export function deleteGrant(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  grant: ExternalGrantRow,
): void {
  deleteGrantRow(deps.db, state.agentId, Number(grant.server_id), grant.tool_name);
}

export function toolDisplayName(tool: EvaluatedExternalTool): string {
  return cleanExternalName(tool.callName, 120, '外部工具');
}

export function checkEligibility(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  input: ToolDispatchInput,
  target: { grant: ExternalGrantRow; tool: EvaluatedExternalTool | undefined },
  serverId: number,
  serverName: string | undefined,
): EvaluatedExternalTool {
  const tool = target.tool;
  if (!tool) {
    deleteGrant(deps, state, target.grant);
    rejectUnavailable(deps, state, input, { reason: 'unavailable', serverId, serverName });
  }
  if (!tool.available) {
    deleteGrant(deps, state, target.grant);
    const readonly = tool.reason === 'destructive' || tool.reason === 'readonly_missing';
    rejectUnavailable(deps, state, input, {
      reason: readonly ? 'not_readonly' : 'unavailable',
      serverId,
      serverName,
      externalToolName: toolDisplayName(tool),
    });
  }
  const match =
    target.grant.tool_fingerprint === tool.toolFingerprint &&
    target.grant.state_fingerprint === tool.stateFingerprint;
  if (!match) {
    deleteGrant(deps, state, target.grant);
    rejectUnavailable(deps, state, input, {
      reason: 'tool_changed',
      serverId,
      serverName,
      externalToolName: toolDisplayName(tool),
    });
  }
  return tool;
}

export function rejectRateLimited(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  tool: EvaluatedExternalTool,
  serverId: number,
  serverName: string | undefined,
  rejection: { scope: 'agent_tool' | 'agent_window'; limit: number; retryAfter: number },
  argsMeta: ExternalArgumentMeta,
): never {
  const detail = buildRateLimitedDetail({
    runId: state.runId,
    agentId: state.agentId,
    agentName: state.agentName,
    serverId,
    serverName: serverName ?? `服务器 ${serverId}`,
    workbenchToolName: state.workbenchToolName,
    externalToolName: toolDisplayName(tool),
    scope: rejection.scope,
    limit: rejection.limit,
    retryAfter: rejection.retryAfter,
    argumentKeys: argsMeta.argumentKeys,
    argumentCount: argsMeta.argumentCount,
    argumentBytes: argsMeta.argumentBytes,
  });
  writeExternalRunAudit(
    { audit: deps.audit, warn: deps.warn, runId: state.runId, startedBy: state.startedBy },
    EXTERNAL_AUDIT_ACTIONS.rate_limited,
    detail,
  );
  throw new ToolDispatchError('rate_limited', EXTERNAL_FAILURE_TEXT.rate_limited);
}

export function listServerGrants(
  deps: ExternalDispatchDeps,
  state: DispatchState,
  serverId: number,
): ExternalGrantRow[] {
  return listGrantRows(deps.db, state.agentId).filter((row) => Number(row.server_id) === serverId);
}

export function evaluatedServerTools(
  deps: ExternalDispatchDeps,
  serverId: number,
  server: ReturnType<ExternalMcpPort['getServer']>,
): EvaluatedExternalTool[] {
  if (server === null) return [];
  return evaluateServerTools(server, deps.port.listTools(serverId), {
    reservedNames: deps.reservedNames,
  });
}
