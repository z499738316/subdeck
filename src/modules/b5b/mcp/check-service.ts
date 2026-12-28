/*
 * B5b MCP 检查（注入 repo/crypto/upstream/clock/cache/notify）：
 * 只有完整工具列表才替换缓存并清理已删除开关；warn/bad 保留旧缓存；
 * 通知走注入端口（B5b 默认 no-op，B7 再接通知派发）。
 * 服务工厂只组装 ctx，检查流程在模块顶层复用。
 */
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger } from '../../../infra/logger.js';
import type { ToolCacheService } from './cache.js';
import { upstreamRowOf } from './config.js';
import type { McpCryptoService } from './crypto.js';
import type { McpUpstreamPort, McpUpstreamResult } from './config.js';
import type { McpAggregationServerRow, McpRepository } from './repository.js';
import { serializeMember, serializeServerView } from './serialize.js';
import {
  clearTriggerBeat,
  publishTriggerEvent,
} from '../../ai-workbench/triggers/event-publisher.js';
import { sanitizeUpstreamMessage } from './text.js';

const CHECK_ERROR_MAX = 200;
const logger = moduleLogger('b5b-mcp-check');

/** 检查上下文（notify 由组合根注入）。 */
export interface CheckContext {
  repo: McpRepository;
  crypto: McpCryptoService;
  cache: ToolCacheService;
  upstream: McpUpstreamPort;
  clock: () => number;
  notify: (event: {
    eventType: string;
    eventKey: string;
    name: string;
    [key: string]: unknown;
  }) => void;
  clearEventState?: (eventType: string, eventKey: string) => void;
}

/** 检查目标 id 组合。 */
export interface CheckIds {
  id?: unknown;
  aggregationId?: unknown;
}

/** applyResult 入参。 */
export interface ApplyResultInput {
  serverKind: string;
  ids: CheckIds;
  name: string;
  eventKey: string;
  result: McpUpstreamResult;
  checkedAt: string;
  expectedCipher: string | null;
}

/** 工具 diff（added/removed 排序；toolCount 为去重后数量）。 */
export interface ToolDiff {
  added: string[];
  removed: string[];
  toolCount: number;
}

export function sanitizeCheckError(value: unknown) {
  let text = String(value || '');
  text = text.replace(
    /\bauthorization\s*:\s*(?:(?:bearer|basic|digest|token)\s+)?\S+/gi,
    'authorization: [REDACTED]',
  );
  text = text.replace(/\bcookie\s*:\s*[^\r\n]+/gi, 'cookie: [REDACTED]');
  text = text.replace(/\bhttps?:\/\/[^\s"'<>]+/gi, '[URL]');
  text = text.replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]');
  text = text.replace(
    /\b(authorization|token|api[-_]?key|secret|cookie)\s*[:=]\s*[^\s&,;"']+/gi,
    '$1=[REDACTED]',
  );
  text = text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '[IP]');
  text = text.replace(
    /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}\b(?::\d{1,5})?/gi,
    '[HOST]',
  );
  text = text.replace(/\p{Cc}+/gu, ' ');
  return sanitizeUpstreamMessage(text.replace(/\s+/g, ' ').trim(), CHECK_ERROR_MAX);
}

export function computeToolDiff(previousTools: unknown, nextTools: unknown): ToolDiff {
  const before = new Set(
    (Array.isArray(previousTools) ? previousTools : [])
      .map((tool) => String(tool?.name || ''))
      .filter(Boolean),
  );
  const after = new Set(
    (Array.isArray(nextTools) ? nextTools : [])
      .map((tool) => String(tool?.name || ''))
      .filter(Boolean),
  );
  return {
    added: [...after].filter((name) => !before.has(name)).sort(),
    removed: [...before].filter((name) => !after.has(name)).sort(),
    toolCount: after.size,
  };
}

function isComplete(result: McpUpstreamResult) {
  return Boolean(
    result &&
    result.status === 'on' &&
    !result.truncated &&
    !(Array.isArray(result.conflicts) && result.conflicts.length) &&
    Array.isArray(result.tools) &&
    result.tools.length > 0,
  );
}

function saveState(
  ctx: CheckContext,
  serverKind: string,
  ids: CheckIds,
  result: McpUpstreamResult,
  checkedAt: string,
  expectedCipher: string | null,
) {
  const error = sanitizeCheckError(result.error);
  if (serverKind === 'resource') {
    const info = ctx.repo.db
      .prepare(
        `UPDATE mcp_servers
            SET last_check_status = ?, last_check_at = ?, last_error = ?, last_error_code = ?
          WHERE id = ? AND config_cipher = ?`,
      )
      .run(
        result.status ?? null,
        checkedAt,
        error,
        result.errorCode || '',
        Number(ids.id),
        expectedCipher,
      );
    return Number(info.changes) > 0;
  }
  const info = ctx.repo.db
    .prepare(
      `UPDATE mcp_aggregation_servers
          SET last_check_status = ?, last_check_at = ?, last_error = ?, last_error_code = ?
        WHERE aggregation_id = ? AND id = ? AND config_cipher = ?`,
    )
    .run(
      result.status ?? null,
      checkedAt,
      error,
      result.errorCode || '',
      Number(ids.aggregationId),
      Number(ids.id),
      expectedCipher,
    );
  return Number(info.changes) > 0;
}

function cleanupRemoved(ctx: CheckContext, serverKind: string, ids: CheckIds, removed: string[]) {
  if (!removed.length) return;
  if (serverKind === 'resource') {
    const remove = ctx.repo.db.prepare(
      'DELETE FROM mcp_tool_prefs WHERE server_id = ? AND tool_name = ?',
    );
    for (const name of removed) remove.run(Number(ids.id), name);
    return;
  }
  const remove = ctx.repo.db.prepare(
    'DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ? AND tool_name = ?',
  );
  for (const name of removed) remove.run(Number(ids.aggregationId), Number(ids.id), name);
}

function clearRecoveredEventState(ctx: CheckContext, eventKey: string) {
  if (typeof ctx.clearEventState !== 'function') return;
  try {
    ctx.clearEventState('mcp_check_failed', eventKey);
  } catch (err) {
    // 清理失败只可能抑制下一次同类通知，不影响巡检结果；只记录安全错误名。
    const name = (err as { name?: unknown } | null | undefined)?.name;
    logger.warn('MCP 检查恢复事件状态清理失败', { name: typeof name === 'string' ? name : '' });
  }
}

function applyResult(
  ctx: CheckContext,
  { serverKind, ids, name, eventKey, result, checkedAt, expectedCipher }: ApplyResultInput,
) {
  // 上游检查期间配置被修改/删除时，UPDATE 影响 0 行：丢弃本次结果，
  // 不覆盖新配置状态、不写工具缓存、不删除新偏好、不发通知。
  if (!saveState(ctx, serverKind, ids, result, checkedAt, expectedCipher)) {
    return { discarded: true, diff: null };
  }
  if (!isComplete(result)) {
    publishTriggerEvent({
      eventKey: 'mcp_check_failed',
      objectKey: `${serverKind}:${Number(ids.id)}`,
      objectName: String(name ?? ''),
      fields: { serverId: Number(ids.id) },
    });
    ctx.notify({ eventType: 'mcp_check_failed', eventKey, name, result });
    return { discarded: false, diff: null };
  }
  clearRecoveredEventState(ctx, eventKey);
  // AC-09-1（批次 3）：巡检成功（恢复）路径清除 mcp_check_failed 窗口节拍——
  // 恢复后短期内再次失败不被窗口吞掉（漏报防护；失败发布不在此分支）。
  clearTriggerBeat('mcp_check_failed', `${serverKind}:${Number(ids.id)}`);
  const previous = ctx.cache.getToolCache(serverKind, Number(ids.id));
  const diff = computeToolDiff(previous?.tools || [], result.tools);
  ctx.cache.saveToolCache(serverKind, Number(ids.id), { tools: result.tools });
  cleanupRemoved(ctx, serverKind, ids, diff.removed);
  if (diff.added.length || diff.removed.length) {
    ctx.notify({ eventType: 'mcp_tools_changed', eventKey, name, ...diff });
  }
  return { discarded: false, diff };
}

function payload(result: McpUpstreamResult, checkedAt: string, diff: ToolDiff | null) {
  return {
    status: result.status,
    httpStatus: 0,
    toolCount: result.toolCount || 0,
    error: sanitizeCheckError(result.error),
    errorCode: result.errorCode || '',
    durationMs: result.durationMs || 0,
    checkedAt,
    diff,
  };
}

function assertCheckActive(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new HttpError(503, '服务正在关闭，已取消检查', { code: 'unavailable' });
  }
}

async function checkResource(
  ctx: CheckContext,
  id: unknown,
  options: { signal?: AbortSignal } = {},
) {
  assertCheckActive(options.signal);
  const row = ctx.repo.getResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const result = await ctx.upstream.checkUpstream(upstreamRowOf(ctx.crypto, row), {
    signal: options.signal || null,
  });
  assertCheckActive(options.signal);
  const checkedAt = new Date(Number(ctx.clock())).toISOString();
  const applied = applyResult(ctx, {
    serverKind: 'resource',
    ids: { id: Number(id) },
    name: row.name,
    eventKey: `resource:${Number(id)}`,
    result,
    checkedAt,
    expectedCipher: row.config_cipher,
  });
  const diff = applied.diff;
  return {
    server: serializeServerView(
      { repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock },
      ctx.repo.getResourceRow(id) || row,
    ),
    diff,
    result: payload(result, checkedAt, diff),
  };
}

/** 聚合成员行（updateMember/聚合内检查后必有；缺行属数据库异常）。 */
function requireMember(
  ctx: CheckContext,
  aggregationId: unknown,
  serverId: unknown,
): McpAggregationServerRow {
  const row = ctx.repo.getMemberRow(aggregationId, serverId);
  if (!row) throw new TypeError('聚合内 MCP 不存在');
  return row;
}

async function checkMember(
  ctx: CheckContext,
  aggregationId: unknown,
  serverId: unknown,
  options: { signal?: AbortSignal } = {},
) {
  assertCheckActive(options.signal);
  const aggregation = ctx.repo.getAggregationRow(aggregationId);
  if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const row = ctx.repo.getMemberRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  const result = await ctx.upstream.checkUpstream(upstreamRowOf(ctx.crypto, row), {
    signal: options.signal || null,
  });
  assertCheckActive(options.signal);
  const checkedAt = new Date(Number(ctx.clock())).toISOString();
  const applied = applyResult(ctx, {
    serverKind: 'aggregation_server',
    ids: { id: Number(serverId), aggregationId: Number(aggregationId) },
    name: `${aggregation.name} / ${row.name}`,
    eventKey: `aggregation:${Number(aggregationId)}:${Number(serverId)}`,
    result,
    checkedAt,
    expectedCipher: row.config_cipher,
  });
  const diff = applied.diff;
  return {
    member: serializeMember(
      { repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock },
      requireMember(ctx, aggregationId, serverId),
    ),
    diff,
    result: payload(result, checkedAt, diff),
  };
}

async function checkAggregation(
  ctx: CheckContext,
  aggregationId: unknown,
  options: { signal?: AbortSignal } = {},
) {
  const aggregation = ctx.repo.getAggregationRow(aggregationId);
  if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const results = [];
  for (const member of ctx.repo.listMemberRows(aggregationId)) {
    assertCheckActive(options.signal);
    results.push(await checkMember(ctx, aggregationId, member.id, options));
  }
  return { aggregation: { id: Number(aggregation.id), name: aggregation.name }, results };
}

export function createCheckService({
  repo,
  crypto,
  cache,
  upstream,
  clock = Date.now,
  notify = () => {},
  clearEventState = undefined,
}: {
  repo?: McpRepository;
  crypto?: McpCryptoService;
  cache?: ToolCacheService;
  upstream?: McpUpstreamPort;
  clock?: () => number;
  notify?: (event: {
    eventType: string;
    eventKey: string;
    name: string;
    [key: string]: unknown;
  }) => void;
  clearEventState?: (eventType: string, eventKey: string) => void;
} = {}) {
  if (!repo || !upstream || !crypto || !cache)
    throw new Error('createCheckService 需要 repo 与 upstream');
  const ctx: CheckContext = {
    repo,
    crypto,
    cache,
    upstream,
    clock,
    notify,
    clearEventState,
  };
  return {
    checkResource: (id: unknown, options?: { signal?: AbortSignal }) =>
      checkResource(ctx, id, options),
    checkMember: (aggregationId: unknown, serverId: unknown, options?: { signal?: AbortSignal }) =>
      checkMember(ctx, aggregationId, serverId, options),
    checkAggregation: (aggregationId: unknown, options?: { signal?: AbortSignal }) =>
      checkAggregation(ctx, aggregationId, options),
  };
}

/** 检查服务类型（由工厂推断；跨文件 `import type` 使用）。 */
export type CheckService = ReturnType<typeof createCheckService>;
