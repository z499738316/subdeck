import { db } from '../../db.js';
import { HttpError } from '../../errors.js';
import {
  assertAggregationExists,
  getAggregationServerRow,
  getMcpAggregation,
  getMcpResource,
  getMcpResourceRow,
  getToolCache,
  listAggregationServerRows,
  saveToolCache,
  serializeAggregationMember,
  upstreamRow,
} from '../../mcp.js';
import { checkUpstream } from '../../mcp-upstream.js';
import {
  clearCheckFailed,
  computeToolDiff,
  notifyCheckFailed,
  notifyToolsChanged,
} from './events.js';

/*
 * MCP 巡检 / 手动检查共用同一套结果落库、工具 diff 与通知逻辑：
 * - 只有完整工具列表（on、无冲突、未截断、工具数 > 0）才替换缓存并清理已删除开关；
 * - warn/bad 保留旧缓存与旧开关，不计算 added/removed；
 * - 失败派发 mcp_check_failed（按资源/成员去重），恢复后清理去重状态，不发恢复通知；
 * - 工具新增/删除派发 mcp_tools_changed，正文只含名称与数量。
 */

const CHECK_ERROR_MAX = 200;

function nowIso() {
  return new Date().toISOString();
}

/**
 * 检查错误落库/返回前脱敏：URL、host、Authorization/Cookie 头、Bearer、
 * 常见 key=value 凭据、IPv4(:port) 与域名统一替换为固定占位，控制字符折叠，
 * 最多 200 字符；errorCode 仍单独保存，不受截断影响。
 */
export function sanitizeCheckError(value) {
  return String(value || '')
    .replace(
      /\bauthorization\s*:\s*(?:(?:bearer|basic|digest|token)\s+)?\S+/gi,
      'authorization: [REDACTED]',
    )
    .replace(/\bcookie\s*:\s*[^\r\n]+/gi, 'cookie: [REDACTED]')
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, '[URL]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(
      /\b(authorization|token|api[-_]?key|secret|cookie)\s*[:=]\s*[^\s&,;"']+/gi,
      '$1=[REDACTED]',
    )
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '[IP]')
    .replace(/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}\b(?::\d{1,5})?/gi, '[HOST]')
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CHECK_ERROR_MAX);
}

function isCompleteCheckResult(result) {
  return Boolean(
    result &&
    result.status === 'on' &&
    !result.truncated &&
    !(Array.isArray(result.conflicts) && result.conflicts.length) &&
    Array.isArray(result.tools) &&
    result.tools.length > 0,
  );
}

function cleanupRemovedToolPrefs({ serverKind, serverId, aggregationId }, removed) {
  if (!removed.length) return;
  if (serverKind === 'resource') {
    const remove = db.prepare('DELETE FROM mcp_tool_prefs WHERE server_id = ? AND tool_name = ?');
    for (const name of removed) remove.run(Number(serverId), name);
    return;
  }
  const remove = db.prepare(
    'DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ? AND tool_name = ?',
  );
  for (const name of removed) remove.run(Number(aggregationId), Number(serverId), name);
}

function saveCheckState(serverKind, { id, aggregationId }, result, checkedAt) {
  const error = sanitizeCheckError(result.error);
  if (serverKind === 'resource') {
    db.prepare(
      `UPDATE mcp_servers
          SET last_check_status = ?, last_check_at = ?, last_error = ?, last_error_code = ?
        WHERE id = ?`,
    ).run(result.status, checkedAt, error, result.errorCode || '', Number(id));
    return;
  }
  db.prepare(
    `UPDATE mcp_aggregation_servers
        SET last_check_status = ?, last_check_at = ?, last_error = ?, last_error_code = ?
      WHERE aggregation_id = ? AND id = ?`,
  ).run(result.status, checkedAt, error, result.errorCode || '', Number(aggregationId), Number(id));
}

function applyCheckResult({ serverKind, id, aggregationId, name, eventKey, result, checkedAt }) {
  saveCheckState(serverKind, { id, aggregationId }, result, checkedAt);
  if (!isCompleteCheckResult(result)) {
    notifyCheckFailed({ key: eventKey, name, result });
    return null;
  }
  const previous = getToolCache(serverKind, Number(id));
  const diff = computeToolDiff(previous?.tools || [], result.tools);
  saveToolCache(serverKind, Number(id), { tools: result.tools });
  cleanupRemovedToolPrefs({ serverKind, serverId: Number(id), aggregationId }, diff.removed);
  notifyToolsChanged({ key: eventKey, name, ...diff });
  clearCheckFailed(eventKey);
  return diff;
}

function checkPayload(result, checkedAt, diff) {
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

export async function checkMcpServer(id) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const result = await checkUpstream(upstreamRow(row));
  const now = nowIso();
  const diff = applyCheckResult({
    serverKind: 'resource',
    id: Number(id),
    name: row.name,
    eventKey: `resource:${Number(id)}`,
    result,
    checkedAt: now,
  });
  return {
    server: getMcpResource(id),
    diff,
    result: checkPayload(result, now, diff),
  };
}

export async function checkAggregationServer(aggregationId, serverId) {
  const aggregation = assertAggregationExists(aggregationId);
  const row = getAggregationServerRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  const result = await checkUpstream(upstreamRow(row));
  const now = nowIso();
  const diff = applyCheckResult({
    serverKind: 'aggregation_server',
    id: Number(serverId),
    aggregationId: Number(aggregationId),
    name: `${aggregation.name} / ${row.name}`,
    eventKey: `aggregation:${Number(aggregationId)}:${Number(serverId)}`,
    result,
    checkedAt: now,
  });
  return {
    member: serializeAggregationMember(getAggregationServerRow(aggregationId, serverId)),
    diff,
    result: checkPayload(result, now, diff),
  };
}

export async function checkAllAggregationServers(aggregationId) {
  assertAggregationExists(aggregationId);
  const members = listAggregationServerRows(aggregationId);
  const results = [];
  for (const member of members) {
    results.push(await checkAggregationServer(aggregationId, member.id));
  }
  return { aggregation: getMcpAggregation(aggregationId), results };
}
