/*
 * 外部 MCP 授权提交（PUT /api/v1/ai-workbench/external-tools/grants，Phase 4 批 7 / F9，§4.9）：
 * 校验顺序冻结：① 形状/类型/未知键/重复/超 100 → 422 validation_failed；
 * ② 角色不存在 → 404 not_found「角色不存在」；③ 角色停用 → 422 agent_disabled；
 * ④ 任一不可授权/映射冲突 → 422 external_tool_not_eligible；整单失败零变更、不回显提交值。
 * 合格项由端口投影计算双指纹写入；单事务全量替换；同内容幂等（added=0/removed=0 无审计）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { ExternalMcpPort } from '../../../shared/external-mcp/port.js';
import {
  EXTERNAL_ERROR_MESSAGES,
  EXTERNAL_GRANTS_MAX,
  FINGERPRINT_PATTERN,
} from '../../../shared/external-mcp/constants.js';
import { cleanExternalName } from '../../../shared/external-mcp/text.js';
import type { AuditWriter } from '../runtime/store.js';
import { writeExternalGrantAudit } from './audit.js';
import { evaluateServerTools } from './evaluate.js';
import { replaceAgentGrants, type NewExternalGrant } from './grants-store.js';
import type { ExternalGrantsUpdateData, ExternalServiceResult } from './types.js';

interface AgentRow {
  id: number;
  name: string;
  enabled: number;
}

export interface GrantsDeps {
  db: PlatformDatabase;
  port: ExternalMcpPort;
  reservedNames: ReadonlySet<string>;
  audit?: AuditWriter;
  warn?: (message: string, fields?: Record<string, unknown>) => void;
  clock?: () => number;
}

export interface GrantsActor {
  username: string;
  ip?: string;
  requestId?: string;
}

interface ParsedGrant {
  serverId: number;
  toolName: string;
}

function fail<T>(status: number, code: string, message: string): ExternalServiceResult<T> {
  return { ok: false, status, code, message };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(record);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(record, key));
}

/** ① 形状校验（封闭体、类型、未知键、重复、超 100）。 */
function parseBody(
  input: unknown,
): { ok: true; agentId: number; grants: ParsedGrant[] } | { ok: false } {
  if (!isPlainObject(input)) return { ok: false };
  if (!exactKeys(input, ['agentId', 'grants'])) return { ok: false };
  const agentId = input.agentId;
  if (typeof agentId !== 'number' || !Number.isInteger(agentId) || agentId <= 0)
    return { ok: false };
  if (!Array.isArray(input.grants)) return { ok: false };
  if (input.grants.length > EXTERNAL_GRANTS_MAX) return { ok: false };
  const grants: ParsedGrant[] = [];
  const seen = new Set<string>();
  for (const item of input.grants) {
    if (!isPlainObject(item)) return { ok: false };
    if (!exactKeys(item, ['serverId', 'toolName'])) return { ok: false };
    const serverId = item.serverId;
    const toolName = item.toolName;
    if (typeof serverId !== 'number' || !Number.isInteger(serverId) || serverId <= 0) {
      return { ok: false };
    }
    if (typeof toolName !== 'string' || toolName.length < 1 || toolName.length > 200) {
      return { ok: false };
    }
    const key = `${serverId}\u0000${toolName}`;
    if (seen.has(key)) return { ok: false };
    seen.add(key);
    grants.push({ serverId, toolName });
  }
  return { ok: true, agentId, grants };
}

interface ResolvedGrant {
  grant: ParsedGrant;
  toolFingerprint: string;
  stateFingerprint: string;
  workbenchName: string;
}

/** ④ 逐项资格：服务器/缓存/开关/只读/schema/名称/双指纹/同请求映射冲突。 */
function resolveEligible(deps: GrantsDeps, grants: readonly ParsedGrant[]): ResolvedGrant[] | null {
  const byServer = new Map<number, ReturnType<ExternalMcpPort['listTools']>>();
  const resolved: ResolvedGrant[] = [];
  const workbenchSeen = new Set<string>();
  for (const grant of grants) {
    const server = deps.port.getServer(grant.serverId);
    if (!server) return null;
    let tools = byServer.get(grant.serverId);
    if (!tools) {
      tools = deps.port.listTools(grant.serverId);
      byServer.set(grant.serverId, tools);
    }
    const evaluated = evaluateServerTools(server, tools, { reservedNames: deps.reservedNames });
    const matches = evaluated.filter((tool) => tool.toolName === grant.toolName);
    if (matches.length !== 1) return null;
    const tool = matches[0];
    if (!tool.available || tool.workbenchName === null) return null;
    if (
      tool.toolFingerprint === null ||
      tool.stateFingerprint === null ||
      !FINGERPRINT_PATTERN.test(tool.toolFingerprint) ||
      !FINGERPRINT_PATTERN.test(tool.stateFingerprint)
    ) {
      return null;
    }
    if (workbenchSeen.has(tool.workbenchName)) return null;
    workbenchSeen.add(tool.workbenchName);
    resolved.push({
      grant,
      toolFingerprint: tool.toolFingerprint,
      stateFingerprint: tool.stateFingerprint,
      workbenchName: tool.workbenchName,
    });
  }
  return resolved;
}

function actorNameOf(actor: GrantsActor): string {
  const raw = typeof actor?.username === 'string' ? actor.username : '';
  const cleaned = cleanExternalName(raw, 128, '');
  return cleaned.slice(0, 128);
}

export function updateExternalGrants(
  deps: GrantsDeps,
  input: unknown,
  actor: GrantsActor,
): ExternalServiceResult<ExternalGrantsUpdateData> {
  const parsed = parseBody(input);
  if (!parsed.ok) return fail(422, 'validation_failed', '请求参数校验未通过');
  const agent = deps.db
    .prepare('SELECT id, name, enabled FROM ai_workbench_agents WHERE id = ?')
    .get(parsed.agentId) as AgentRow | undefined;
  if (!agent) return fail(404, 'not_found', EXTERNAL_ERROR_MESSAGES.role_not_found);
  if (Number(agent.enabled) !== 1) {
    return fail(422, 'agent_disabled', EXTERNAL_ERROR_MESSAGES.agent_disabled);
  }
  const eligible = resolveEligible(deps, parsed.grants);
  if (eligible === null) {
    return fail(
      422,
      'external_tool_not_eligible',
      EXTERNAL_ERROR_MESSAGES.external_tool_not_eligible,
    );
  }
  const rows: NewExternalGrant[] = eligible.map((item) => ({
    serverId: item.grant.serverId,
    toolName: item.grant.toolName,
    toolFingerprint: item.toolFingerprint,
    stateFingerprint: item.stateFingerprint,
  }));
  const now = (deps.clock ?? Date.now)();
  const result = replaceAgentGrants(deps.db, parsed.agentId, rows, actorNameOf(actor), now);
  if (result.added > 0 || result.removed > 0) {
    const agentName = cleanExternalName(agent.name, 80, '角色');
    writeExternalGrantAudit(deps.audit, deps.warn, {
      agentId: parsed.agentId,
      agentName,
      detail: {
        agentId: parsed.agentId,
        agentName,
        addedCount: result.added,
        removedCount: result.removed,
        totalCount: result.count,
        serverIds: result.serverIds,
      },
      actor,
    });
  }
  return {
    ok: true,
    data: {
      agentId: parsed.agentId,
      count: result.count,
      added: result.added,
      removed: result.removed,
    },
  };
}
