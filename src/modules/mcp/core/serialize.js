/**
 * MCP 资源/聚合/成员序列化与 token/工具计数（S6-3 自 src/mcp.js 原样移出，
 * owner=src/mcp.js）。
 *
 * 安全语义冻结：只暴露 env/header 键名与数量、布尔与计数，绝不返回值、
 * config_cipher 或 ...row 扩散；公开地址由 buildPublicUrl 拼接。
 */
import { db } from '../../../db.js';
import { buildPublicUrl } from '../../../infra/public-url.js';
import { getToolCache } from './cache.js';
import { decodeMcpConfig } from './config.js';
import {
  getAggregationRow,
  getMcpResourceRow,
  listAggregationRows,
  listAggregationServerRows,
  listMcpResourceRows,
} from './rows.js';

function tokenCounts(endpointType, endpointId) {
  const rows = db
    .prepare(
      'SELECT revoked_at, enabled, expires_at FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ?',
    )
    .all(endpointType, endpointId);
  const now = Date.now();
  const summary = { total: rows.length, active: 0, expired: 0, revoked: 0 };
  for (const row of rows) {
    if (row.revoked_at || Number(row.enabled) === 0) summary.revoked += 1;
    else if (row.expires_at && new Date(row.expires_at).getTime() <= now) summary.expired += 1;
    else summary.active += 1;
  }
  return summary;
}

function toolCounts(serverKind, serverId) {
  const cache = getToolCache(serverKind, serverId);
  return {
    toolCount: cache?.tools?.length || 0,
    toolCacheAt: cache?.lastSeenAt || '',
  };
}

export function serializeMcpResource(row, publicInfo = {}) {
  const config = decodeMcpConfig(row.config_cipher);
  const pathName = `/mcp/s/${row.slug}`;
  const baseUrl = publicInfo.baseUrl || '';
  const tokens = tokenCounts('resource', row.id);
  const tools = toolCounts('resource', row.id);
  return {
    id: Number(row.id),
    name: row.name,
    slug: row.slug,
    builtin: false,
    locked: false,
    transport: row.transport,
    host: row.host || '',
    enabled: Boolean(row.enabled),
    directEnabled: Boolean(row.direct_enabled),
    directPath: pathName,
    path: pathName,
    url: buildPublicUrl(baseUrl, pathName),
    urlSource: publicInfo.urlSource || 'relative',
    publicUrlAvailable: Boolean(publicInfo.publicUrlAvailable),
    warning: publicInfo.warning || null,
    allowPrivate: Boolean(config.allowPrivate),
    envKeys: config.env.map((item) => item.key),
    headerKeys: config.headers.map((item) => item.key),
    envCount: config.env.length,
    headerCount: config.headers.length,
    hasConfig: Boolean(config.url || config.command),
    timeout: config.timeout,
    lastCheckStatus: row.last_check_status || '',
    lastCheckAt: row.last_check_at || '',
    lastError: row.last_error || '',
    lastErrorCode: row.last_error_code || '',
    health: {
      status: row.last_check_status || 'unknown',
      lastCheckAt: row.last_check_at || '',
      lastError: row.last_error || '',
      lastErrorCode: row.last_error_code || '',
      toolCount: tools.toolCount,
    },
    toolCount: tools.toolCount,
    toolCacheAt: tools.toolCacheAt,
    tokenCount: tokens.total,
    activeTokenCount: tokens.active,
    expiredTokenCount: tokens.expired,
    revokedTokenCount: tokens.revoked,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listMcpResources(publicInfo = {}) {
  return listMcpResourceRows().map((row) => serializeMcpResource(row, publicInfo));
}

export function getMcpResource(id, publicInfo = {}) {
  const row = getMcpResourceRow(id);
  return row ? serializeMcpResource(row, publicInfo) : null;
}

export function serializeAggregationMember(row) {
  const config = decodeMcpConfig(row.config_cipher);
  const cache = getToolCache('aggregation_server', row.id);
  return {
    id: Number(row.id),
    aggregationId: Number(row.aggregation_id),
    name: row.name,
    slug: row.slug,
    transport: row.transport,
    host: row.host || '',
    enabled: Boolean(row.enabled),
    allowPrivate: Boolean(config.allowPrivate),
    envKeys: config.env.map((item) => item.key),
    headerKeys: config.headers.map((item) => item.key),
    envCount: config.env.length,
    headerCount: config.headers.length,
    timeout: config.timeout,
    lastCheckStatus: row.last_check_status || '',
    lastCheckAt: row.last_check_at || '',
    lastError: row.last_error || '',
    lastErrorCode: row.last_error_code || '',
    health: {
      status: row.last_check_status || 'unknown',
      lastCheckAt: row.last_check_at || '',
      lastError: row.last_error || '',
      lastErrorCode: row.last_error_code || '',
      toolCount: cache?.tools?.length || 0,
    },
    toolCount: cache?.tools?.length || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function aggregationHealth(members) {
  const enabled = members.filter((item) => item.enabled);
  if (!enabled.length) {
    return { status: 'on', lastCheckAt: '', lastError: '', toolCount: 0 };
  }
  const statuses = enabled.map((item) => item.lastCheckStatus || 'unknown');
  let status = 'warn';
  if (statuses.every((value) => value === 'on')) status = 'on';
  else if (statuses.every((value) => value === 'bad')) status = 'bad';
  else if (statuses.every((value) => value === 'unknown')) status = 'unknown';
  const lastCheckAt =
    enabled
      .map((item) => item.lastCheckAt)
      .filter(Boolean)
      .sort()
      .pop() || '';
  const lastError = enabled.find((item) => item.lastError)?.lastError || '';
  const lastErrorCode = enabled.find((item) => item.lastErrorCode)?.lastErrorCode || '';
  const toolCount = enabled.reduce((total, item) => total + (item.toolCount || 0), 0);
  return { status, lastCheckAt, lastError, lastErrorCode, toolCount };
}

export function serializeAggregation(row, publicInfo = {}) {
  const members = listAggregationServerRows(row.id).map(serializeAggregationMember);
  const pathName = `/mcp/g/${row.slug}`;
  const baseUrl = publicInfo.baseUrl || '';
  const tokens = tokenCounts('aggregation', row.id);
  return {
    id: Number(row.id),
    name: row.name,
    slug: row.slug,
    description: row.description || '',
    enabled: Boolean(row.enabled),
    // 与普通聚合一致：只有 NULL 是永久，空串等异常值原样输出，由读取侧 fail-closed。
    expiresAt: row.expires_at ?? null,
    path: pathName,
    directPath: pathName,
    url: buildPublicUrl(baseUrl, pathName),
    urlSource: publicInfo.urlSource || 'relative',
    publicUrlAvailable: Boolean(publicInfo.publicUrlAvailable),
    warning: publicInfo.warning || null,
    serverCount: members.length,
    enabledServerCount: members.filter((item) => item.enabled).length,
    toolCount: members.reduce((total, item) => total + item.toolCount, 0),
    health: aggregationHealth(members),
    tokenCount: tokens.total,
    activeTokenCount: tokens.active,
    expiredTokenCount: tokens.expired,
    revokedTokenCount: tokens.revoked,
    members,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listMcpAggregations(publicInfo = {}) {
  return listAggregationRows().map((row) => serializeAggregation(row, publicInfo));
}

export function getMcpAggregation(id, publicInfo = {}) {
  const row = getAggregationRow(id);
  return row ? serializeAggregation(row, publicInfo) : null;
}
