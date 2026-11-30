/**
 * MCP 聚合与聚合成员 CRUD（S6-3 自 src/mcp.js 原样移出，owner=src/mcp.js）。
 *
 * normalizeMcpServerInput 只由根门面注入；删除/成员删除事务边界、Token 撤销、
 * 缓存/偏好/事件清理顺序与错误文案逐字保持；聚合停用清理事件状态。
 */
import { db } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { encryptSecret } from '../../../infra/crypto.js';
import { isAggregateExpired, normalizeExpiryInput } from '../../../shared/aggregate-expiry.js';
import { revokeEndpointTokens } from '../../../mcp-tokens.js';
import { clearObjectEventState } from '../events.js';
import {
  assertMcpSlug,
  generateMcpSlug,
  nextAggregationMemberId,
  nextMcpAggregationId,
} from '../mcp-slugs.js';
import { deleteToolCache } from './cache.js';
import { decodeMcpConfig, MCP_NAME_MAX } from './config.js';
import {
  aggregationSlugExists,
  getAggregationRow,
  getAggregationServerRow,
  listAggregationServerRows,
  memberSlugExists,
} from './rows.js';
import {
  getMcpAggregation,
  serializeAggregation,
  serializeAggregationMember,
} from './serialize.js';
import { failInput, nowIso } from './shared.js';

let normalizeMcpServerInput;

export function createAggregationCrud(deps) {
  normalizeMcpServerInput = deps.normalizeMcpServerInput;
  return {
    normalizeAggregationInput,
    createMcpAggregation,
    updateMcpAggregation,
    deleteMcpAggregation,
    assertAggregationExists,
    createAggregationServer,
    updateAggregationServer,
    deleteAggregationServer,
  };
}

function assertAggregationConfirm(value) {
  if (value !== true && value !== '1' && value !== 1 && value !== 'true') {
    throw new HttpError(400, '删除聚合需要确认', { code: 'confirmation_required' });
  }
}

function normalizeAggregationInput(input, existing = null) {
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
  const description = String(source.description ?? existing?.description ?? '')
    .trim()
    .slice(0, 500);
  const enabled =
    source.enabled === undefined
      ? existing
        ? Boolean(existing.enabled)
        : true
      : Boolean(source.enabled);
  const expiry = normalizeExpiryInput(
    source.expiresAt === undefined ? (existing ? existing.expires_at : null) : source.expiresAt,
  );
  if (expiry.error) {
    throw new HttpError(400, expiry.error, { code: 'invalid_expires_at', field: 'expiresAt' });
  }
  let slug = existing?.slug || '';
  if (source.slug !== undefined && String(source.slug).trim() !== '') {
    slug = assertMcpSlug(source.slug);
    if (aggregationSlugExists(slug, existing ? Number(existing.id) : null)) {
      throw new HttpError(409, '该 slug 已被其他聚合使用', {
        code: 'slug_conflict',
        field: 'slug',
      });
    }
  }
  return { name, slug, description, enabled, expiresAt: expiry.value };
}

function createMcpAggregation(input) {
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
  const enabled = isAggregateExpired(value.expiresAt) ? false : value.enabled;
  const info = db
    .prepare(
      `INSERT INTO mcp_aggregations
         (name, slug, description, enabled, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(value.name, slug, value.description, enabled ? 1 : 0, value.expiresAt, now, now);
  return getMcpAggregation(Number(info.lastInsertRowid));
}

function updateMcpAggregation(id, input) {
  const row = getAggregationRow(id);
  if (!row) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const value = normalizeAggregationInput(input, row);
  const expiredBefore = isAggregateExpired(row.expires_at);
  // 仅启用（未提交新有效期）且已到期：明确拒绝，不悄悄改期（R4）。
  if (value.enabled && expiredBefore && input.expiresAt === undefined) {
    throw new HttpError(400, '有效期已过，请先续期', { code: 'aggregation_expired' });
  }
  // 续期保存不自动恢复启用；新到期时刻已过去同样保持停用。
  const enabled =
    value.enabled && !expiredBefore && !isAggregateExpired(value.expiresAt) ? true : false;
  db.prepare(
    `UPDATE mcp_aggregations
        SET name = ?, slug = ?, description = ?, enabled = ?, expires_at = ?, updated_at = ?
      WHERE id = ?`,
  ).run(
    value.name,
    value.slug,
    value.description,
    enabled ? 1 : 0,
    value.expiresAt,
    nowIso(),
    Number(id),
  );
  if (!value.enabled) {
    for (const member of listAggregationServerRows(id)) {
      clearObjectEventState(`aggregation:${Number(id)}:${Number(member.id)}`);
    }
  }
  return getMcpAggregation(id);
}

function deleteMcpAggregation(id, { confirm } = {}) {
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
  return {
    aggregation: serializeAggregation(row),
    tokenIds,
    memberIds: members.map((item) => Number(item.id)),
  };
}

function assertAggregationExists(id) {
  const row = getAggregationRow(id);
  if (!row) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  return row;
}

function createAggregationServer(aggregationId, input) {
  const aggregation = assertAggregationExists(aggregationId);
  const result = normalizeMcpServerInput(input, null, { kind: 'member' });
  failInput(result);
  const value = result.value;
  let slug;
  if (input?.slug !== undefined && String(input.slug).trim() !== '') {
    slug = assertMcpSlug(input.slug);
    if (memberSlugExists(aggregation.id, slug)) {
      throw new HttpError(409, '该 slug 已在本聚合内使用', {
        code: 'slug_conflict',
        field: 'slug',
      });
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
       VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown', NULL, '', ?, ?)`,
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
      now,
    );
  return serializeAggregationMember(getAggregationServerRow(aggregation.id, info.lastInsertRowid));
}

function updateAggregationServer(aggregationId, serverId, input) {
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
      throw new HttpError(409, '该 slug 已在本聚合内使用', {
        code: 'slug_conflict',
        field: 'slug',
      });
    }
  }
  const configChanged =
    value.transport !== row.transport ||
    JSON.stringify(value.config) !== JSON.stringify(existing.config);
  db.prepare(
    `UPDATE mcp_aggregation_servers
        SET name = ?, slug = ?, transport = ?, config_cipher = ?, host = ?, enabled = ?, updated_at = ?
      WHERE aggregation_id = ? AND id = ?`,
  ).run(
    value.name,
    slug,
    value.transport,
    encryptSecret(JSON.stringify(value.config)),
    value.host,
    value.enabled ? 1 : 0,
    nowIso(),
    Number(aggregationId),
    Number(serverId),
  );
  if (configChanged) {
    db.prepare(
      `UPDATE mcp_aggregation_servers
          SET last_check_status = 'unknown', last_check_at = NULL, last_error = '',
              last_error_code = ''
        WHERE aggregation_id = ? AND id = ?`,
    ).run(Number(aggregationId), Number(serverId));
    deleteToolCache('aggregation_server', Number(serverId));
    db.prepare('DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ?').run(
      Number(aggregationId),
      Number(serverId),
    );
  }
  if (configChanged || !value.enabled) {
    clearObjectEventState(`aggregation:${Number(aggregationId)}:${Number(serverId)}`);
  }
  return serializeAggregationMember(getAggregationServerRow(aggregationId, serverId));
}

function deleteAggregationServer(aggregationId, serverId) {
  assertAggregationExists(aggregationId);
  const row = getAggregationServerRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ?').run(
      Number(aggregationId),
      Number(serverId),
    );
    deleteToolCache('aggregation_server', Number(serverId));
    db.prepare('DELETE FROM mcp_aggregation_servers WHERE aggregation_id = ? AND id = ?').run(
      Number(aggregationId),
      Number(serverId),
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
