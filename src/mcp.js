/**
 * MCP 资源层 / 聚合层配置与健康检查。
 *
 * - 资源层：每个外部 MCP 有全局唯一 slug 与 `/mcp/s/<slug>` 直连；
 *   内置 subdeck 为虚拟 id=0，不落 mcp_servers。
 * - 聚合层：聚合内自建 MCP，slug 仅在聚合内唯一，工具名 `<slug>__<tool>`。
 * - 两层完全独立；配置整体 AES-GCM 加密，列表只暴露键名与数量。
 */
import { db } from './db.js';
import { HttpError } from './errors.js';
import { decryptSecret, encryptSecret } from './infra/crypto.js';
import { DATA_DIR } from './infra/paths.js';
import {
  assertMcpSlug,
  generateMcpSlug,
  nextAggregationMemberId,
  nextMcpAggregationId,
  nextMcpServerId,
} from './modules/mcp/mcp-slugs.js';
export { validateMcpSlug } from './modules/mcp/mcp-slugs.js';
import { isPrivateIp } from './tvbox.js';
import { revokeEndpointTokens } from './mcp-tokens.js';
import { buildPublicUrl } from './infra/public-url.js';
import { fetchUpstreamTools } from './mcp-upstream.js';
import { clearObjectEventState } from './modules/mcp/events.js';
import { createMcpServerNormalize } from './modules/mcp-server/normalize/index.js';
import { createMcpConfigExport } from './modules/mcp-server/export/index.js';

export const MCP_TRANSPORTS = ['stdio', 'http', 'sse', 'ws'];
export const MCP_EXPORT_FORMATS = ['claude', 'ccswitch'];
export const MCP_NAME_MAX = 60;
export const MCP_COMMAND_MAX = 512;
export const MCP_ARGS_MAX = 50;
export const MCP_ARGS_TOTAL_MAX = 8 * 1024;
export const MCP_ARG_MAX = 2048;
export const MCP_URL_MAX = 2048;
export const MCP_ENV_MAX = 30;
export const MCP_HEADER_MAX = 20;
export const MCP_VALUE_MAX = 4096;
export const MCP_TIMEOUT_DEFAULT = 60;
export const MCP_TIMEOUT_MIN = 1;
export const MCP_TIMEOUT_MAX = 300;
export const MCP_CACHE_TTL_MS = 5 * 60 * 1000;
export const MCP_CACHE_BUDGET_MS = 10_000;

function nowIso() {
  return new Date().toISOString();
}

/* ------------------------------- Slug ------------------------------- */

export function resourceSlugExists(slug, excludeId = null) {
  return Boolean(
    db
      .prepare('SELECT id FROM mcp_servers WHERE slug = ? AND id <> ?')
      .get(slug, excludeId === null ? -1 : excludeId)
  );
}

export function aggregationSlugExists(slug, excludeId = null) {
  return Boolean(
    db
      .prepare('SELECT id FROM mcp_aggregations WHERE slug = ? AND id <> ?')
      .get(slug, excludeId === null ? -1 : excludeId)
  );
}

/* ----------------------------- 配置解析 ----------------------------- */

export function decodeMcpConfig(cipher) {
  const empty = {
    command: '',
    args: [],
    url: '',
    env: [],
    headers: [],
    allowPrivate: false,
    cwd: '',
    timeout: MCP_TIMEOUT_DEFAULT,
  };
  if (!cipher) return empty;
  let parsed;
  try {
    const raw = decryptSecret(cipher);
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
  return {
    command: typeof parsed.command === 'string' ? parsed.command : '',
    args: Array.isArray(parsed.args) ? parsed.args.filter((item) => typeof item === 'string') : [],
    url: typeof parsed.url === 'string' ? parsed.url : '',
    env: Array.isArray(parsed.env)
      ? parsed.env.filter(
          (item) => item && typeof item.key === 'string' && typeof item.value === 'string'
        )
      : [],
    headers: Array.isArray(parsed.headers)
      ? parsed.headers.filter(
          (item) => item && typeof item.key === 'string' && typeof item.value === 'string'
        )
      : [],
    allowPrivate: Boolean(parsed.allowPrivate),
    cwd: typeof parsed.cwd === 'string' ? parsed.cwd : '',
    timeout: Number.isFinite(Number(parsed.timeout)) ? Number(parsed.timeout) : MCP_TIMEOUT_DEFAULT,
  };
}

/** 网关/健康检查使用的上游行（解密后的配置，不返回前端）。 */
export function upstreamRow(row) {
  return { transport: row.transport, config: decodeMcpConfig(row.config_cipher) };
}

function tokenCounts(endpointType, endpointId) {
  const rows = db
    .prepare('SELECT revoked_at, enabled, expires_at FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ?')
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

export function listMcpResourceRows() {
  return db.prepare('SELECT * FROM mcp_servers ORDER BY id ASC').all();
}

export function listMcpResources(publicInfo = {}) {
  return listMcpResourceRows().map((row) => serializeMcpResource(row, publicInfo));
}

export function getMcpResourceRow(id) {
  const numeric = Number(id);
  return Number.isInteger(numeric) && numeric > 0
    ? db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(numeric) || null
    : null;
}

export function getMcpResource(id, publicInfo = {}) {
  const row = getMcpResourceRow(id);
  return row ? serializeMcpResource(row, publicInfo) : null;
}

export function getMcpResourceBySlug(slug) {
  return db.prepare('SELECT * FROM mcp_servers WHERE slug = ?').get(String(slug || '')) || null;
}

/* --------------------------- 输入校验 --------------------------- */
/*
 * 归一化域（S4-18 移至 src/modules/mcp-server/normalize/）：normalizePairs、
 * checkStdioCommand、validateStdioCwd、validateUpstreamUrl、normalizeMcpServerInput
 * 及 ENV_KEY_RE 等私有项按原顺序分段归位；共享项（decodeMcpConfig、MCP_* 公共
 * 常量、isPrivateIp、DATA_DIR）留根单主，经冻结 deps 注入，目录不反向 import
 * 本门面。公共签名保持 (input, existing = null, options = {})，arity=1。
 */
const MCP_NORMALIZE_DEPS = Object.freeze({
  decodeMcpConfig,
  MCP_TRANSPORTS,
  MCP_NAME_MAX,
  MCP_COMMAND_MAX,
  MCP_ARGS_MAX,
  MCP_ARGS_TOTAL_MAX,
  MCP_ARG_MAX,
  MCP_URL_MAX,
  MCP_ENV_MAX,
  MCP_HEADER_MAX,
  MCP_VALUE_MAX,
  MCP_TIMEOUT_DEFAULT,
  MCP_TIMEOUT_MIN,
  MCP_TIMEOUT_MAX,
  isPrivateIp,
  DATA_DIR,
});
const { normalizeMcpServerInput: normalizeMcpServerInputImpl } =
  createMcpServerNormalize(MCP_NORMALIZE_DEPS);

export function normalizeMcpServerInput(input, existing = null, options = {}) {
  return normalizeMcpServerInputImpl(input, existing, options);
}

function failInput(result) {
  if (!result.errors.length) return;
  throw new HttpError(400, result.errors[0], {
    code: 'invalid_config',
    errors: result.errors,
    errorDetails: result.errorDetails,
    field: result.errorDetails[0]?.field,
  });
}

/* ----------------------------- 资源 CRUD ----------------------------- */

function existingResource(id) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  return { row, config: decodeMcpConfig(row.config_cipher) };
}

export function createMcpServer(input) {
  const result = normalizeMcpServerInput(input);
  failInput(result);
  const value = result.value;
  let slug;
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    slug = assertMcpSlug(input.slug);
    if (resourceSlugExists(slug)) {
      throw new HttpError(409, '该 slug 已被其他 MCP 使用', { code: 'slug_conflict', field: 'slug' });
    }
  } else {
    slug = generateMcpSlug({
      name: value.name,
      prefix: 'mcp',
      id: nextMcpServerId(),
      exists: (candidate) => resourceSlugExists(candidate),
    });
  }
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO mcp_servers
        (name, slug, transport, config_cipher, host, enabled, direct_enabled,
         builtin, locked, last_check_status, last_check_at, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'unknown', NULL, '', ?, ?)`
    )
    .run(
      value.name,
      slug,
      value.transport,
      encryptSecret(JSON.stringify(value.config)),
      value.host,
      value.enabled ? 1 : 0,
      value.directEnabled ? 1 : 0,
      now,
      now
    );
  return getMcpResource(Number(info.lastInsertRowid));
}

export function updateMcpServer(id, input) {
  const existing = existingResource(id);
  const result = normalizeMcpServerInput(input, existing);
  failInput(result);
  const value = result.value;
  let slug = existing.row.slug;
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    slug = assertMcpSlug(input.slug);
    if (resourceSlugExists(slug, Number(id))) {
      throw new HttpError(409, '该 slug 已被其他 MCP 使用', { code: 'slug_conflict', field: 'slug' });
    }
  }
  const configChanged =
    value.transport !== existing.row.transport ||
    JSON.stringify(value.config) !== JSON.stringify(existing.config);
  db.prepare(
    `UPDATE mcp_servers
        SET name = ?, slug = ?, transport = ?, config_cipher = ?, host = ?,
            enabled = ?, direct_enabled = ?, updated_at = ?
      WHERE id = ?`
  ).run(
    value.name,
    slug,
    value.transport,
    encryptSecret(JSON.stringify(value.config)),
    value.host,
    value.enabled ? 1 : 0,
    value.directEnabled ? 1 : 0,
    nowIso(),
    Number(id)
  );
  if (configChanged) {
    db.prepare(
      `UPDATE mcp_servers
          SET last_check_status = 'unknown', last_check_at = NULL, last_error = '',
              last_error_code = ''
        WHERE id = ?`
    ).run(Number(id));
    deleteToolCache('resource', Number(id));
    db.prepare('DELETE FROM mcp_tool_prefs WHERE server_id = ?').run(Number(id));
  }
  if (configChanged || !value.enabled) clearObjectEventState(`resource:${Number(id)}`);
  return getMcpResource(id);
}

export function deleteMcpServer(id) {
  const existing = existingResource(id);
  let tokenIds;
  db.exec('BEGIN IMMEDIATE');
  try {
    tokenIds = revokeEndpointTokens('resource', Number(id));
    db.prepare('DELETE FROM mcp_tool_prefs WHERE server_id = ?').run(Number(id));
    deleteToolCache('resource', Number(id));
    db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(Number(id));
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
  clearObjectEventState(`resource:${Number(id)}`);
  return { resource: serializeMcpResource(existing.row), tokenIds };
}

/* ------------------------------ 聚合 CRUD ------------------------------ */

function assertAggregationConfirm(value) {
  if (value !== true && value !== '1' && value !== 1 && value !== 'true') {
    throw new HttpError(400, '删除聚合需要确认', { code: 'confirmation_required' });
  }
}

export function normalizeAggregationInput(input, existing = null) {
  const source = input && typeof input === 'object' ? input : {};
  // 聚合是独立层：只接受自身字段，资源/成员关联字段必须显式报错而不是被静默忽略。
  const crossLayerFields = [
    'resourceId',
    'resource_id',
    'resourceIds',
    'resource_ids',
    'serverId',
    'server_id',
    'memberId',
    'member_id',
    'memberIds',
    'member_ids',
  ];
  for (const field of crossLayerFields) {
    if (source[field] !== undefined) {
      throw new HttpError(400, '聚合不接受跨层字段', { code: 'invalid_field', field });
    }
  }
  const name = String(source.name ?? existing?.name ?? '').trim();
  if (!name) throw new HttpError(400, '名称不能为空', { code: 'invalid_name', field: 'name' });
  if (name.length > MCP_NAME_MAX) {
    throw new HttpError(400, `名称不能超过 ${MCP_NAME_MAX} 个字符`, {
      code: 'invalid_name',
      field: 'name',
    });
  }
  const description = String(source.description ?? existing?.description ?? '').trim().slice(0, 500);
  const enabled =
    source.enabled === undefined ? (existing ? Boolean(existing.enabled) : true) : Boolean(source.enabled);
  let slug = existing?.slug || '';
  if (source.slug !== undefined && String(source.slug).trim() !== '') {
    slug = assertMcpSlug(source.slug);
    if (aggregationSlugExists(slug, existing ? Number(existing.id) : null)) {
      throw new HttpError(409, '该 slug 已被其他聚合使用', { code: 'slug_conflict', field: 'slug' });
    }
  }
  return { name, slug, description, enabled };
}

export function listAggregationRows() {
  return db.prepare('SELECT * FROM mcp_aggregations ORDER BY id ASC').all();
}

export function getAggregationRow(id) {
  const numeric = Number(id);
  return Number.isInteger(numeric) && numeric > 0
    ? db.prepare('SELECT * FROM mcp_aggregations WHERE id = ?').get(numeric) || null
    : null;
}

export function getAggregationBySlug(slug) {
  return db.prepare('SELECT * FROM mcp_aggregations WHERE slug = ?').get(String(slug || '')) || null;
}

export function listAggregationServerRows(aggregationId) {
  return db
    .prepare('SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? ORDER BY id ASC')
    .all(Number(aggregationId));
}

export function getAggregationServerRow(aggregationId, serverId) {
  return (
    db
      .prepare('SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? AND id = ?')
      .get(Number(aggregationId), Number(serverId)) || null
  );
}

export function getAggregationServerBySlug(aggregationId, slug) {
  return (
    db
      .prepare('SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? AND slug = ?')
      .get(Number(aggregationId), String(slug || '')) || null
  );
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
  const lastCheckAt = enabled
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

export function createMcpAggregation(input) {
  const value = normalizeAggregationInput(input);
  let slug = value.slug;
  if (!slug) {
    slug = generateMcpSlug({
      name: value.name,
      prefix: 'mcp-agg',
      id: nextMcpAggregationId(),
      exists: (candidate) => aggregationSlugExists(candidate),
    });
  }
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO mcp_aggregations (name, slug, description, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(value.name, slug, value.description, value.enabled ? 1 : 0, now, now);
  return getMcpAggregation(Number(info.lastInsertRowid));
}

export function updateMcpAggregation(id, input) {
  const row = getAggregationRow(id);
  if (!row) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const value = normalizeAggregationInput(input, row);
  db.prepare(
    'UPDATE mcp_aggregations SET name = ?, slug = ?, description = ?, enabled = ?, updated_at = ? WHERE id = ?'
  ).run(value.name, value.slug, value.description, value.enabled ? 1 : 0, nowIso(), Number(id));
  if (!value.enabled) {
    for (const member of listAggregationServerRows(id)) {
      clearObjectEventState(`aggregation:${Number(id)}:${Number(member.id)}`);
    }
  }
  return getMcpAggregation(id);
}

export function deleteMcpAggregation(id, { confirm } = {}) {
  assertAggregationConfirm(confirm);
  const row = getAggregationRow(id);
  if (!row) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const members = listAggregationServerRows(id);
  let tokenIds;
  db.exec('BEGIN IMMEDIATE');
  try {
    tokenIds = revokeEndpointTokens('aggregation', Number(id));
    db.prepare('DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ?').run(Number(id));
    for (const member of members) deleteToolCache('aggregation_server', member.id);
    db.prepare('DELETE FROM mcp_aggregation_servers WHERE aggregation_id = ?').run(Number(id));
    db.prepare('DELETE FROM mcp_aggregations WHERE id = ?').run(Number(id));
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
  for (const member of members) {
    clearObjectEventState(`aggregation:${Number(id)}:${Number(member.id)}`);
  }
  return { aggregation: serializeAggregation(row), tokenIds, memberIds: members.map((item) => Number(item.id)) };
}

function memberSlugExists(aggregationId, slug, excludeId = null) {
  return Boolean(
    db
      .prepare(
        'SELECT id FROM mcp_aggregation_servers WHERE aggregation_id = ? AND slug = ? AND id <> ?'
      )
      .get(Number(aggregationId), slug, excludeId === null ? -1 : excludeId)
  );
}

export function assertAggregationExists(id) {
  const row = getAggregationRow(id);
  if (!row) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  return row;
}

export function createAggregationServer(aggregationId, input) {
  const aggregation = assertAggregationExists(aggregationId);
  const result = normalizeMcpServerInput(input, null, { kind: 'member' });
  failInput(result);
  const value = result.value;
  let slug;
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    slug = assertMcpSlug(input.slug);
    if (memberSlugExists(aggregation.id, slug)) {
      throw new HttpError(409, '该 slug 已在本聚合内使用', { code: 'slug_conflict', field: 'slug' });
    }
  } else {
    slug = generateMcpSlug({
      name: value.name,
      prefix: 'mcp',
      id: nextAggregationMemberId(aggregation.id),
      exists: (candidate) => memberSlugExists(aggregation.id, candidate),
    });
  }
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO mcp_aggregation_servers
        (aggregation_id, name, slug, transport, config_cipher, host, enabled,
         last_check_status, last_check_at, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown', NULL, '', ?, ?)`
    )
    .run(
      Number(aggregation.id),
      value.name,
      slug,
      value.transport,
      encryptSecret(JSON.stringify(value.config)),
      value.host,
      value.enabled ? 1 : 0,
      now,
      now
    );
  return serializeAggregationMember(getAggregationServerRow(aggregation.id, info.lastInsertRowid));
}

export function updateAggregationServer(aggregationId, serverId, input) {
  assertAggregationExists(aggregationId);
  const row = getAggregationServerRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  const existing = { row, config: decodeMcpConfig(row.config_cipher) };
  const result = normalizeMcpServerInput(input, existing, { kind: 'member' });
  failInput(result);
  const value = result.value;
  let slug = row.slug;
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    slug = assertMcpSlug(input.slug);
    if (memberSlugExists(aggregationId, slug, Number(serverId))) {
      throw new HttpError(409, '该 slug 已在本聚合内使用', { code: 'slug_conflict', field: 'slug' });
    }
  }
  const configChanged =
    value.transport !== row.transport ||
    JSON.stringify(value.config) !== JSON.stringify(existing.config);
  db.prepare(
    `UPDATE mcp_aggregation_servers
        SET name = ?, slug = ?, transport = ?, config_cipher = ?, host = ?, enabled = ?, updated_at = ?
      WHERE aggregation_id = ? AND id = ?`
  ).run(
    value.name,
    slug,
    value.transport,
    encryptSecret(JSON.stringify(value.config)),
    value.host,
    value.enabled ? 1 : 0,
    nowIso(),
    Number(aggregationId),
    Number(serverId)
  );
  if (configChanged) {
    db.prepare(
      `UPDATE mcp_aggregation_servers
          SET last_check_status = 'unknown', last_check_at = NULL, last_error = '',
              last_error_code = ''
        WHERE aggregation_id = ? AND id = ?`
    ).run(Number(aggregationId), Number(serverId));
    deleteToolCache('aggregation_server', Number(serverId));
    db.prepare('DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ?').run(
      Number(aggregationId),
      Number(serverId)
    );
  }
  if (configChanged || !value.enabled) {
    clearObjectEventState(`aggregation:${Number(aggregationId)}:${Number(serverId)}`);
  }
  return serializeAggregationMember(getAggregationServerRow(aggregationId, serverId));
}

export function deleteAggregationServer(aggregationId, serverId) {
  assertAggregationExists(aggregationId);
  const row = getAggregationServerRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ?').run(
      Number(aggregationId),
      Number(serverId)
    );
    deleteToolCache('aggregation_server', Number(serverId));
    db.prepare('DELETE FROM mcp_aggregation_servers WHERE aggregation_id = ? AND id = ?').run(
      Number(aggregationId),
      Number(serverId)
    );
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
  clearObjectEventState(`aggregation:${Number(aggregationId)}:${Number(serverId)}`);
  return { server: serializeAggregationMember(row) };
}

/* ------------------------------- 缓存 ------------------------------- */

export function getToolCache(serverKind, serverId) {
  const row = db
    .prepare('SELECT * FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?')
    .get(serverKind, Number(serverId));
  if (!row) return null;
  let tools;
  try {
    const parsed = JSON.parse(row.tools_json || '[]');
    tools = Array.isArray(parsed) ? parsed : [];
  } catch {
    tools = [];
  }
  return {
    serverKind: row.server_kind,
    serverId: Number(row.server_id),
    tools,
    toolCount: Number(row.tool_count) || tools.length,
    lastSeenAt: row.last_seen_at || '',
    lastError: row.last_error || '',
  };
}

export function saveToolCache(serverKind, serverId, { tools, error = '', truncated = false } = {}) {
  const now = nowIso();
  const list = Array.isArray(tools) ? tools : [];
  db.prepare(
    `INSERT INTO mcp_tool_cache (server_kind, server_id, tools_json, tool_count, last_seen_at, last_error)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(server_kind, server_id) DO UPDATE SET
       tools_json = excluded.tools_json,
       tool_count = excluded.tool_count,
       last_seen_at = excluded.last_seen_at,
       last_error = excluded.last_error`
  ).run(
    serverKind,
    Number(serverId),
    JSON.stringify(list),
    list.length,
    now,
    truncated ? 'tool_limit_exceeded' : error
  );
  return getToolCache(serverKind, serverId);
}

export function deleteToolCache(serverKind, serverId) {
  db.prepare('DELETE FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?').run(
    serverKind,
    Number(serverId)
  );
}

export function isToolCacheStale(cache) {
  if (!cache) return true;
  const seen = new Date(cache.lastSeenAt || 0).getTime();
  return !Number.isFinite(seen) || Date.now() - seen > MCP_CACHE_TTL_MS;
}

async function refreshCacheFor(row, { kind, id, budgetMs = MCP_CACHE_BUDGET_MS }) {
  const result = await fetchUpstreamTools(upstreamRow(row), { budgetMs });
  saveToolCache(kind, id, { tools: result.tools, truncated: result.truncated });
  return result;
}

export async function refreshResourceTools(id, options = {}) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  return refreshCacheFor(row, { kind: 'resource', id: Number(id), ...options });
}

export async function refreshAggregationServerTools(aggregationId, serverId, options = {}) {
  const row = getAggregationServerRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  return refreshCacheFor(row, {
    kind: 'aggregation_server',
    id: Number(serverId),
    ...options,
  });
}

/**
 * 读取资源工具列表；缓存不存在或过期时同步刷新，总预算 10 秒。
 * 刷新失败时返回旧缓存（可能为空），不抛错。
 */
export async function ensureResourceTools(id, { force = false } = {}) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  let cache = getToolCache('resource', Number(id));
  if (force || !cache) {
    try {
      await refreshResourceTools(id);
      cache = getToolCache('resource', Number(id));
    } catch {
      cache = cache || getToolCache('resource', Number(id));
    }
  } else if (isToolCacheStale(cache)) {
    // 返回旧缓存，后台刷新。
    refreshResourceTools(id).catch(() => null);
  }
  return cache;
}

export async function ensureAggregationServerTools(aggregationId, serverId, { force = false } = {}) {
  let cache = getToolCache('aggregation_server', Number(serverId));
  if (force || !cache) {
    try {
      await refreshAggregationServerTools(aggregationId, serverId);
      cache = getToolCache('aggregation_server', Number(serverId));
    } catch {
      cache = cache || getToolCache('aggregation_server', Number(serverId));
    }
  } else if (isToolCacheStale(cache)) {
    refreshAggregationServerTools(aggregationId, serverId).catch(() => null);
  }
  return cache;
}

/* ---------------------------- 工具开关 ---------------------------- */

export async function getResourceToolsConfig(id, { refresh = false } = {}) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const cache = await ensureResourceTools(id, { force: refresh });
  const prefs = new Map();
  for (const item of db
    .prepare('SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ?')
    .all(Number(id))) {
    prefs.set(item.tool_name, Boolean(item.enabled));
  }
  const tools = (cache?.tools || []).map((tool) => {
    const hasPref = prefs.has(tool.name);
    return {
      name: tool.name,
      originalName: tool.originalName || tool.name,
      title: tool.title || tool.name,
      description: tool.description || '',
      inputSchema: tool.inputSchema || { type: 'object', properties: {} },
      annotations: tool.annotations || {},
      enabled: hasPref ? prefs.get(tool.name) : false,
      defaultEnabled: false,
      available: Boolean(row.enabled),
      unavailableReason: row.enabled ? '' : '资源已停用',
      firstSeen: true,
    };
  });
  return {
    server: serializeMcpResource(row),
    tools,
    toolCount: tools.length,
    enabledCount: tools.filter((tool) => tool.enabled).length,
    cachedAt: cache?.lastSeenAt || '',
    lastError: cache?.lastError || '',
    notice: '外部 MCP 无法识别读写风险，新发现工具默认关闭；请确认用途后开启。',
  };
}

export function saveResourceToolPrefs(id, input = {}) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const cache = getToolCache('resource', Number(id));
  const known = new Map((cache?.tools || []).map((tool) => [tool.name, tool]));
  const changes = collectToolChanges(input, known);
  const timestamp = nowIso();
  const upsert = db.prepare(
    `INSERT INTO mcp_tool_prefs (server_id, tool_name, enabled, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(server_id, tool_name) DO UPDATE SET
       enabled = excluded.enabled, updated_at = excluded.updated_at`
  );
  for (const [name, enabled] of changes) upsert.run(Number(id), name, enabled ? 1 : 0, timestamp);
  return { changed: changes.size, tools: [...changes.keys()], serverId: Number(id) };
}

function collectToolChanges(input, known) {
  const changes = new Map();
  const add = (name, enabled) => {
    const key = String(name || '');
    if (!known.has(key)) {
      throw new HttpError(400, `未知工具：${key}`, { code: 'unknown_tool', tool: key });
    }
    changes.set(key, Boolean(enabled));
  };
  if (Array.isArray(input.tools)) {
    for (const item of input.tools) add(item?.name ?? item?.toolName, item?.enabled);
  } else if (input.prefs && typeof input.prefs === 'object') {
    for (const [name, enabled] of Object.entries(input.prefs)) add(name, enabled);
  } else if (input.tools && typeof input.tools === 'object') {
    for (const [name, enabled] of Object.entries(input.tools)) add(name, enabled);
  }
  if (!changes.size) throw new HttpError(400, '没有可更新的工具', { code: 'invalid_params' });
  return changes;
}

export async function getAggregationToolsConfig(id, { refresh = false } = {}) {
  const aggregation = getAggregationRow(id);
  if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const members = listAggregationServerRows(id);
  const prefRows = db
    .prepare('SELECT server_id, tool_name, enabled FROM mcp_aggregation_tools WHERE aggregation_id = ?')
    .all(Number(id));
  const prefMap = new Map(prefRows.map((row) => [`${row.server_id}:${row.tool_name}`, Boolean(row.enabled)]));
  const out = [];
  for (const member of members) {
    const cache = refresh
      ? await ensureAggregationServerTools(id, member.id, { force: true })
      : getToolCache('aggregation_server', member.id);
    if (refresh && !cache) continue;
    for (const tool of cache?.tools || []) {
      const finalName = `${member.slug}__${tool.name}`;
      const key = `${member.id}:${tool.name}`;
      out.push({
        serverId: Number(member.id),
        serverName: member.name,
        serverSlug: member.slug,
        memberEnabled: Boolean(member.enabled),
        name: finalName,
        finalName,
        originalName: tool.originalName || tool.name,
        toolName: tool.name,
        title: tool.title || tool.name,
        description: tool.description || '',
        inputSchema: tool.inputSchema || { type: 'object', properties: {} },
        annotations: tool.annotations || {},
        enabled: prefMap.has(key) ? prefMap.get(key) : false,
        defaultEnabled: false,
        available: Boolean(member.enabled),
        unavailableReason: member.enabled ? '' : '成员已停用',
      });
    }
  }
  out.sort((left, right) => left.name.localeCompare(right.name));
  return {
    aggregation: serializeAggregation(aggregation),
    tools: out,
    toolCount: out.length,
    enabledCount: out.filter((tool) => tool.enabled).length,
    notice: '成员工具默认关闭；最终工具名固定为 <成员slug>__<工具名>。',
  };
}

export function saveAggregationToolPrefs(id, input = {}) {
  const aggregation = getAggregationRow(id);
  if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const members = new Map(listAggregationServerRows(id).map((row) => [Number(row.id), row]));
  const known = new Map();
  for (const member of members.values()) {
    const cache = getToolCache('aggregation_server', member.id);
    for (const tool of cache?.tools || []) {
      known.set(`${member.id}:${tool.name}`, tool);
      known.set(`${member.slug}__${tool.name}`, tool);
    }
  }
  const changes = new Map();
  const add = (serverId, toolName, enabled) => {
    const key = `${Number(serverId)}:${String(toolName || '')}`;
    if (!known.has(key)) {
      throw new HttpError(400, `未知工具：${toolName}`, {
        code: 'unknown_tool',
        serverId,
        tool: toolName,
      });
    }
    changes.set(key, Boolean(enabled));
  };
  if (Array.isArray(input.tools)) {
    for (const item of input.tools) {
      if (item?.serverId === undefined) {
        const finalName = String(item?.name || item?.finalName || '');
        const index = finalName.indexOf('__');
        if (index <= 0) {
          throw new HttpError(400, '未知工具', { code: 'unknown_tool', tool: finalName });
        }
        const member = [...members.values()].find((row) => row.slug === finalName.slice(0, index));
        if (!member) {
          throw new HttpError(400, '未知工具', { code: 'unknown_tool', tool: finalName });
        }
        add(member.id, finalName.slice(index + 2), item.enabled);
      } else {
        add(item.serverId, item.toolName ?? item.name, item.enabled);
      }
    }
  } else if (input.tools && typeof input.tools === 'object') {
    for (const [key, enabled] of Object.entries(input.tools)) {
      if (key.includes(':')) {
        const [serverId, toolName] = key.split(/:(.*)/s);
        add(serverId, toolName, enabled);
      } else {
        const index = key.indexOf('__');
        const member = [...members.values()].find((row) => row.slug === key.slice(0, index));
        if (index <= 0 || !member) {
          throw new HttpError(400, `未知工具：${key}`, { code: 'unknown_tool', tool: key });
        }
        add(member.id, key.slice(index + 2), enabled);
      }
    }
  }
  if (!changes.size) throw new HttpError(400, '没有可更新的工具', { code: 'invalid_params' });
  const timestamp = nowIso();
  const upsert = db.prepare(
    `INSERT INTO mcp_aggregation_tools (aggregation_id, server_id, tool_name, enabled)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(aggregation_id, server_id, tool_name) DO UPDATE SET enabled = excluded.enabled`
  );
  for (const [key, enabled] of changes) {
    const [serverId, toolName] = key.split(/:(.*)/s);
    upsert.run(Number(id), Number(serverId), toolName, enabled ? 1 : 0);
  }
  return { changed: changes.size, aggregationId: Number(id), updatedAt: timestamp };
}

/* -------------------------------- 导出 -------------------------------- */
/*
 * 导出域（S4-18 移至 src/modules/mcp-server/export/）：gatewayExportEntry、
 * placeholderToken、placeholderName、buildUpstreamExportEntry、exportMcpConfig
 * 整域搬迁；decodeMcpConfig、buildPublicUrl、DB 行查询与 MCP_EXPORT_FORMATS
 * 留根单主、经冻结 deps 注入。公共签名保持 exportMcpConfig({...} = {})，arity=0。
 */
const MCP_EXPORT_DEPS = Object.freeze({
  decodeMcpConfig,
  buildPublicUrl,
  getAggregationRow,
  listAggregationServerRows,
  getMcpResourceRow,
  listMcpResourceRows,
  MCP_EXPORT_FORMATS,
});
const { exportMcpConfig: exportMcpConfigImpl } = createMcpConfigExport(MCP_EXPORT_DEPS);

export function exportMcpConfig(options = {}) {
  return exportMcpConfigImpl(options);
}
