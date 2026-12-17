/*
 * B5b MCP 资源/聚合/成员序列化（注入 db/crypto/clock）：字段白名单与 2.x 一致，
 * 但 env/header 只给计数（不给键名/值），lastError 输出前脱敏，绝不含
 * config_cipher、Token 哈希或明文。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { buildPublicUrl, decodeMcpConfig } from './config.js';
import type { McpCryptoService } from './crypto.js';
import type { McpToolEntry } from './cache.js';
import type {
  McpAggregationRow,
  McpAggregationServerRow,
  McpRepository,
  McpServerRow,
  McpTokenStatusRow,
  McpToolCacheRow,
} from './repository.js';
import { sanitizeUpstreamMessage } from './text.js';

/** 公开地址 seam 传入的附加信息（路由层解析，可能是相对地址）。 */
export interface McpPublicInfo {
  baseUrl?: unknown;
  urlSource?: unknown;
  publicUrlAvailable?: unknown;
  warning?: unknown;
}

/** 序列化上下文（跨服务复用同一组注入端口）。 */
export interface SerializeContext {
  repo: McpRepository;
  crypto: McpCryptoService;
  clock: () => number;
}

/** 聚合健康视图的行投影。 */
interface MemberHealthInput {
  enabled: unknown;
  lastCheckStatus?: string;
  lastCheckAt?: string;
  lastError?: string;
  lastErrorCode?: string;
  toolCount?: number;
}

function tokenCounts(
  db: PlatformDatabase,
  endpointType: unknown,
  endpointId: unknown,
  nowMs: unknown,
) {
  const rows = db
    .prepare(
      'SELECT revoked_at, enabled, expires_at FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ?',
    )
    .all(String(endpointType), Number(endpointId)) as McpTokenStatusRow[];
  const now = Number(nowMs);
  const summary = { total: rows.length, active: 0, expired: 0, revoked: 0 };
  for (const row of rows) {
    if (row.revoked_at || Number(row.enabled) === 0) summary.revoked += 1;
    else if (row.expires_at && new Date(row.expires_at).getTime() <= now) summary.expired += 1;
    else summary.active += 1;
  }
  return summary;
}

function parseCache(row: McpToolCacheRow | null): McpToolEntry[] | null {
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.tools_json || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function toolCounts(repo: McpRepository, serverKind: string, serverId: unknown) {
  const cache = repo.getToolCache(serverKind, serverId);
  const tools = parseCache(cache);
  return {
    toolCount: tools ? tools.length : 0,
    toolCacheAt: cache?.last_seen_at || '',
  };
}

function safeError(value: unknown) {
  return sanitizeUpstreamMessage(value);
}

function healthOf(row: McpServerRow | McpAggregationServerRow, toolCount: number) {
  return {
    status: row.last_check_status || 'unknown',
    lastCheckAt: row.last_check_at || '',
    lastError: safeError(row.last_error),
    lastErrorCode: row.last_error_code || '',
    toolCount,
  };
}

export function serializeServerView(
  { repo, crypto, clock }: SerializeContext,
  row: McpServerRow,
  publicInfo: McpPublicInfo = {},
) {
  const config = decodeMcpConfig(crypto, row.config_cipher);
  const path = `/mcp/s/${row.slug}`;
  const baseUrl = publicInfo.baseUrl || '';
  const tokens = tokenCounts(repo.db, 'resource', row.id, clock());
  const tools = toolCounts(repo, 'resource', row.id);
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
    directPath: path,
    path,
    url: buildPublicUrl(baseUrl, path),
    urlSource: publicInfo.urlSource || 'relative',
    publicUrlAvailable: Boolean(publicInfo.publicUrlAvailable),
    warning: publicInfo.warning || null,
    allowPrivate: config.allowPrivate,
    envCount: config.env.length,
    headerCount: config.headers.length,
    hasConfig: Boolean(config.url || config.command),
    timeout: config.timeout,
    lastCheckStatus: row.last_check_status || '',
    lastCheckAt: row.last_check_at || '',
    lastError: safeError(row.last_error),
    lastErrorCode: row.last_error_code || '',
    health: healthOf(row, tools.toolCount),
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

export function serializeMember({ repo, crypto }: SerializeContext, row: McpAggregationServerRow) {
  const config = decodeMcpConfig(crypto, row.config_cipher);
  const tools = toolCounts(repo, 'aggregation_server', row.id);
  return {
    id: Number(row.id),
    aggregationId: Number(row.aggregation_id),
    name: row.name,
    slug: row.slug,
    transport: row.transport,
    host: row.host || '',
    enabled: Boolean(row.enabled),
    allowPrivate: config.allowPrivate,
    envCount: config.env.length,
    headerCount: config.headers.length,
    timeout: config.timeout,
    lastCheckStatus: row.last_check_status || '',
    lastCheckAt: row.last_check_at || '',
    lastError: safeError(row.last_error),
    lastErrorCode: row.last_error_code || '',
    health: healthOf(row, tools.toolCount),
    toolCount: tools.toolCount,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function aggregationHealth(members: MemberHealthInput[]) {
  const enabled = members.filter((item) => item.enabled);
  if (!enabled.length) return { status: 'on', lastCheckAt: '', lastError: '', toolCount: 0 };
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
  return { status, lastCheckAt, lastError: safeError(lastError), lastErrorCode, toolCount };
}

export function serializeAggregation(
  { repo, crypto, clock }: SerializeContext,
  row: McpAggregationRow,
  publicInfo: McpPublicInfo = {},
) {
  const members = repo
    .listMemberRows(row.id)
    .map((member) => serializeMember({ repo, crypto, clock }, member));
  const path = `/mcp/g/${row.slug}`;
  const baseUrl = publicInfo.baseUrl || '';
  const tokens = tokenCounts(repo.db, 'aggregation', row.id, clock());
  return {
    id: Number(row.id),
    name: row.name,
    slug: row.slug,
    description: row.description || '',
    enabled: Boolean(row.enabled),
    expiresAt: row.expires_at ?? null,
    path,
    directPath: path,
    url: buildPublicUrl(baseUrl, path),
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
    revision: Number(row.revision) || 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function serializeServerViewList(
  context: SerializeContext,
  rows: McpServerRow[],
  publicInfo?: McpPublicInfo,
) {
  return rows.map((row) => serializeServerView(context, row, publicInfo));
}

export function serializeAggregationList(
  context: SerializeContext,
  rows: McpAggregationRow[],
  publicInfo?: McpPublicInfo,
) {
  return rows.map((row) => serializeAggregation(context, row, publicInfo));
}
