import { db } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import {
  generateToken,
  getMcpTokenSummary,
  MCP_TOKEN_NAME_MAX,
  normalizeMcpExpiry,
  normalizeMcpRateLimit,
  normalizeToolScope,
  nowIso,
  PROFILE_KEYS,
  publicTokenRow,
  tokenEndpointType,
} from './normalize.js';

export function listMcpTokenRows({ endpointType, endpointId } = {}) {
  let sql = 'SELECT * FROM mcp_tokens';
  const params = [];
  if (endpointType !== undefined && endpointId !== undefined) {
    sql += ' WHERE endpoint_type = ? AND endpoint_id = ?';
    params.push(endpointType, endpointId);
  }
  sql += ' ORDER BY id DESC';
  return db.prepare(sql).all(...params);
}

export function listMcpTokens(filter = {}) {
  return listMcpTokenRows(filter).map(publicTokenRow);
}

export function countMcpTokens(filter = {}) {
  const items = listMcpTokens(filter);
  return { total: items.length, ...getMcpTokenSummary(items) };
}

export function getMcpTokenRow(id) {
  const numeric = Number(id);
  return Number.isInteger(numeric) && numeric > 0
    ? db.prepare('SELECT * FROM mcp_tokens WHERE id = ?').get(numeric) || null
    : null;
}

export function getMcpToken(id) {
  const row = getMcpTokenRow(id);
  return row ? publicTokenRow(row) : null;
}

export function createMcpToken(
  input = {},
  { endpointType, endpointId, validateToolScope = null } = {},
) {
  const name = String(input.name ?? '').trim();
  if (!name)
    throw new HttpError(400, 'Token 名称不能为空', { code: 'invalid_name', field: 'name' });
  if (name.length > MCP_TOKEN_NAME_MAX) {
    throw new HttpError(400, `Token 名称不能超过 ${MCP_TOKEN_NAME_MAX} 个字符`, {
      code: 'invalid_name',
      field: 'name',
    });
  }
  const type = tokenEndpointType(endpointType);
  const numericId = Number(endpointId);
  if (!Number.isInteger(numericId) || numericId < 0) {
    throw new HttpError(400, '端点 ID 无效', { code: 'invalid_endpoint' });
  }
  const profile = String(input.profile ?? 'readonly');
  if (!PROFILE_KEYS.has(profile)) {
    throw new HttpError(400, '未知 Profile', { code: 'invalid_profile', field: 'profile' });
  }
  const expiresAt = normalizeMcpExpiry(
    input.expiresInDays ?? input.expiryDays,
    input.permanent === true || input.expiryDays === 'permanent' || input.validity === 'permanent',
  );
  const rateLimit = normalizeMcpRateLimit(input.rateLimit);
  const toolScope = normalizeToolScope(input.toolScope);
  if (typeof validateToolScope === 'function' && toolScope.length) validateToolScope(toolScope);
  const generated = generateToken();
  const createdAt = nowIso();
  const result = db
    .prepare(
      `INSERT INTO mcp_tokens
        (name, endpoint_type, endpoint_id, profile, token_hash, token_prefix,
         scopes, tool_scope, rate_limit, expires_at, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'read', ?, ?, ?, 1, ?)`,
    )
    .run(
      name,
      type,
      numericId,
      profile,
      generated.hash,
      generated.prefix,
      JSON.stringify(toolScope),
      rateLimit,
      expiresAt,
      createdAt,
    );
  const row = getMcpTokenRow(result.lastInsertRowid);
  return { token: generated.plain, plaintext: generated.plain, item: publicTokenRow(row) };
}

export function rotateMcpToken(id) {
  const row = getMcpTokenRow(id);
  if (!row) throw new HttpError(404, 'Token 不存在', { code: 'token_not_found' });
  if (row.revoked_at || Number(row.enabled) === 0) {
    throw new HttpError(400, '已撤销的 Token 不能轮换', { code: 'token_revoked' });
  }
  const generated = generateToken();
  db.prepare(
    'UPDATE mcp_tokens SET token_prefix = ?, token_hash = ?, revoked_at = NULL, enabled = 1 WHERE id = ?',
  ).run(generated.prefix, generated.hash, row.id);
  return {
    token: generated.plain,
    plaintext: generated.plain,
    item: publicTokenRow(getMcpTokenRow(row.id)),
    previousPrefix: row.token_prefix,
  };
}

export function revokeMcpToken(id) {
  const row = getMcpTokenRow(id);
  if (!row) throw new HttpError(404, 'Token 不存在', { code: 'token_not_found' });
  if (!row.revoked_at) {
    db.prepare('UPDATE mcp_tokens SET revoked_at = ?, enabled = 0 WHERE id = ?').run(
      nowIso(),
      row.id,
    );
  }
  return publicTokenRow(getMcpTokenRow(row.id));
}

export function revokeEndpointTokens(endpointType, endpointId) {
  const rows = db
    .prepare(
      'SELECT id FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ? AND revoked_at IS NULL',
    )
    .all(endpointType, endpointId);
  const now = nowIso();
  for (const row of rows) {
    db.prepare('UPDATE mcp_tokens SET revoked_at = ?, enabled = 0 WHERE id = ?').run(now, row.id);
  }
  return rows.map((row) => Number(row.id));
}

export function getMcpTokenLastUsedSummary(filter = {}) {
  let sql = `SELECT MAX(last_used_at) AS lastUsedAt FROM mcp_tokens
             WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`;
  const params = [nowIso()];
  if (filter.endpointType !== undefined && filter.endpointId !== undefined) {
    sql += ' AND endpoint_type = ? AND endpoint_id = ?';
    params.push(filter.endpointType, filter.endpointId);
  }
  return db.prepare(sql).get(...params)?.lastUsedAt || '';
}
