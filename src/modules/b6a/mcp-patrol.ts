/*
 * B6a MCP 后台巡检单轮：检查启用的资源 MCP 与聚合成员；
 * 仅当本次巡检完整成功且工具列表确有新增/删除时，向受影响端点广播 tools/list_changed。
 * 广播只带标准方法名，不携带工具名/URL/slug/token；失败/无变化/端点停用不广播。
 */
import { isAggregateExpired } from '../../shared/aggregate-expiry.js';
import type { PlatformDatabase, SqlRow } from '../../types/db.js';

interface PatrolOutcome {
  diff?: { added?: unknown; removed?: unknown } | null;
}

interface PatrolChecks {
  checkResource?: (id: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>;
  checkMember?: (
    aggregationId: unknown,
    memberId: unknown,
    options?: { signal?: AbortSignal },
  ) => Promise<unknown>;
}

interface PatrolGateway {
  broadcastToolsChanged?: (endpointType: string, endpointId: number) => unknown;
}

export interface McpPatrolContext {
  db: PlatformDatabase;
  services: {
    b5b?: {
      admin?: { checks?: PatrolChecks };
      gateway?: PatrolGateway;
    };
  };
  clock: () => number;
  signal?: AbortSignal;
  stopped?: Set<string>;
}

interface ResourceFlagRow extends SqlRow {
  enabled: number;
  direct_enabled: number;
}

interface AggregationFlagRow extends SqlRow {
  enabled: number;
  expires_at: string | null;
  member_enabled: number;
}

function patrolStopped(ctx: McpPatrolContext) {
  return Boolean(ctx.signal?.aborted || ctx.stopped?.has('mcp-patrol'));
}

function hasToolDiff(outcome: unknown) {
  const diff = (outcome as PatrolOutcome | null | undefined)?.diff;
  if (!diff) return false;
  const added = Array.isArray(diff.added) ? diff.added.length : 0;
  const removed = Array.isArray(diff.removed) ? diff.removed.length : 0;
  return added > 0 || removed > 0;
}

function markAffected(seen: Set<string>, endpointType: string, endpointId: number) {
  const key = `${endpointType}:${endpointId}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

function broadcastResource(
  ctx: McpPatrolContext,
  gateway: PatrolGateway | undefined,
  resourceId: number,
  outcome: unknown,
  seen: Set<string>,
) {
  if (!hasToolDiff(outcome)) return;
  const row = ctx.db
    .prepare('SELECT enabled, direct_enabled FROM mcp_servers WHERE id = ?')
    .get(resourceId) as ResourceFlagRow | undefined;
  if (!row || Number(row.enabled) !== 1 || Number(row.direct_enabled) !== 1) return;
  if (!markAffected(seen, 'resource', resourceId)) return;
  try {
    gateway?.broadcastToolsChanged?.('resource', resourceId);
  } catch {
    /* 广播失败不影响巡检结果 */
  }
}

function broadcastMember(
  ctx: McpPatrolContext,
  gateway: PatrolGateway | undefined,
  aggregationId: number,
  memberId: number,
  outcome: unknown,
  seen: Set<string>,
) {
  if (!hasToolDiff(outcome)) return;
  const row = ctx.db
    .prepare(
      `SELECT aggregation.enabled AS enabled,
              aggregation.expires_at AS expires_at,
              member.enabled AS member_enabled
         FROM mcp_aggregation_servers AS member
         JOIN mcp_aggregations AS aggregation ON aggregation.id = member.aggregation_id
        WHERE member.id = ? AND member.aggregation_id = ?`,
    )
    .get(memberId, aggregationId) as AggregationFlagRow | undefined;
  if (!row || Number(row.enabled) !== 1 || Number(row.member_enabled) !== 1) return;
  if (isAggregateExpired(row.expires_at, Number(ctx.clock()))) return;
  if (!markAffected(seen, 'aggregation', aggregationId)) return;
  try {
    gateway?.broadcastToolsChanged?.('aggregation', aggregationId);
  } catch {
    /* 广播失败不影响巡检结果 */
  }
}

async function patrolResources(ctx: McpPatrolContext, checks: PatrolChecks, seen: Set<string>) {
  const rows = ctx.db.prepare('SELECT id FROM mcp_servers WHERE enabled = 1').all();
  for (const row of rows) {
    if (patrolStopped(ctx)) return;
    const resourceId = Number((row as { id?: unknown }).id);
    const outcome = await checks
      .checkResource?.(resourceId, { signal: ctx.signal })
      .catch((): null => null);
    if (patrolStopped(ctx)) return;
    broadcastResource(ctx, ctx.services.b5b?.gateway, resourceId, outcome, seen);
  }
}

async function patrolMembers(ctx: McpPatrolContext, checks: PatrolChecks, seen: Set<string>) {
  const members = ctx.db
    .prepare(
      `SELECT member.aggregation_id, member.id
         FROM mcp_aggregation_servers AS member
         JOIN mcp_aggregations AS aggregation ON aggregation.id = member.aggregation_id
        WHERE member.enabled = 1 AND aggregation.enabled = 1`,
    )
    .all();
  for (const member of members) {
    if (patrolStopped(ctx)) return;
    const view = member as { aggregation_id?: unknown; id?: unknown };
    const aggregationId = Number(view.aggregation_id);
    const memberId = Number(view.id);
    const outcome = await checks
      .checkMember?.(aggregationId, memberId, { signal: ctx.signal })
      .catch((): null => null);
    if (patrolStopped(ctx)) return;
    broadcastMember(ctx, ctx.services.b5b?.gateway, aggregationId, memberId, outcome, seen);
  }
}

/** 一轮后台巡检（导出供任务调度与单测直接驱动）。 */
export async function runMcpPatrolCycle(ctx: McpPatrolContext): Promise<void> {
  const checks = ctx.services.b5b?.admin?.checks;
  if (!checks) return;
  const seen = new Set<string>();
  await patrolResources(ctx, checks, seen);
  if (patrolStopped(ctx)) return;
  await patrolMembers(ctx, checks, seen);
}
