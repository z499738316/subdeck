/**
 * MCP Token：端点绑定、哈希存储、轮换与撤销。
 *
 * 只保存 SHA-256 哈希与前缀；明文只在创建/轮换响应中返回一次。
 * Token 的 endpoint_type + endpoint_id 在生命周期内不可变。
 */
import crypto from 'node:crypto';

import { db } from './db.js';
import { HttpError } from './errors.js';
import { MCP_PROFILE_DEFS } from './mcp-server.js';

export const MCP_TOKEN_PREFIX_LENGTH = 12;
export const MCP_TOKEN_RATE_DEFAULT = 60;
export const MCP_TOKEN_RATE_MIN = 1;
export const MCP_TOKEN_RATE_MAX = 600;
export const MCP_TOKEN_NAME_MAX = 64;
export const MCP_ENDPOINT_TYPES = ['resource', 'aggregation'];

const PROFILE_KEYS = new Set(MCP_PROFILE_DEFS.map((item) => item.key));
const lastUsedMemo = new Map();

function nowIso() {
  return new Date().toISOString();
}

export function hashToken(plain) {
  return crypto.createHash('sha256').update(String(plain)).digest('hex');
}

export function generateToken() {
  const prefix = `sdk_${crypto.randomBytes(4).toString('hex')}`;
  const secret = crypto.randomBytes(24).toString('hex');
  const plain = `${prefix}_${secret}`;
  return { plain, prefix: plain.slice(0, MCP_TOKEN_PREFIX_LENGTH), hash: hashToken(plain) };
}

export function normalizeMcpRateLimit(value) {
  const number = Number(value ?? MCP_TOKEN_RATE_DEFAULT);
  if (!Number.isInteger(number) || number < MCP_TOKEN_RATE_MIN || number > MCP_TOKEN_RATE_MAX) {
    throw new HttpError(
      400,
      `每分钟限流必须在 ${MCP_TOKEN_RATE_MIN}–${MCP_TOKEN_RATE_MAX} 之间`,
      { code: 'invalid_rate_limit', field: 'rateLimit' }
    );
  }
  return number;
}

export function normalizeMcpExpiry(value, passive = false) {
  if (passive || value === undefined || value === null || value === '' || value === 'permanent') {
    return null;
  }
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw new HttpError(400, '有效期必须是 1–3650 天或永久', {
      code: 'invalid_expiry',
      field: 'expiresInDays',
    });
  }
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

export function normalizeToolScope(value) {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new HttpError(400, 'toolScope 必须是工具名数组', {
      code: 'invalid_tool_scope',
      field: 'toolScope',
    });
  }
  const names = [...new Set(value.map((item) => item.trim()).filter(Boolean))].slice(0, 200);
  // 非空数组清洗后为空（如 [' ', '']）不得静默退化为“全部已启用”，否则授权范围放宽。
  if (value.length > 0 && names.length === 0) {
    throw new HttpError(400, 'toolScope 不能只包含空白工具名', {
      code: 'invalid_tool_scope',
      field: 'toolScope',
    });
  }
  return names;
}

function parseToolScope(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function tokenEndpointType(value) {
  const type = String(value || '').trim();
  if (!MCP_ENDPOINT_TYPES.includes(type)) {
    throw new HttpError(400, '端点类型必须是 resource / aggregation', {
      code: 'invalid_endpoint_type',
    });
  }
  return type;
}

function tokenStatus(row, now = Date.now()) {
  if (row.revoked_at || Number(row.enabled) === 0) return 'revoked';
  if (row.expires_at && new Date(row.expires_at).getTime() <= now) return 'expired';
  return 'active';
}

export function publicTokenRow(row) {
  return {
    id: row.id,
    name: row.name,
    endpointType: row.endpoint_type,
    endpointId: row.endpoint_id,
    tokenPrefix: row.token_prefix,
    prefix: row.token_prefix,
    profile: row.profile,
    scope: row.scopes || 'read',
    scopes: row.scopes || 'read',
    toolScope: parseToolScope(row.tool_scope),
    rateLimit: row.rate_limit,
    expiresAt: row.expires_at,
    permanent: !row.expires_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    status: tokenStatus(row),
    enabled: Number(row.enabled) !== 0,
  };
}

export function getMcpTokenSummary(items) {
  const summary = { active: 0, expired: 0, revoked: 0 };
  for (const item of items) summary[item.status] = (summary[item.status] || 0) + 1;
  return summary;
}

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

export function createMcpToken(input = {}, { endpointType, endpointId, validateToolScope = null } = {}) {
  const name = String(input.name ?? '').trim();
  if (!name) throw new HttpError(400, 'Token 名称不能为空', { code: 'invalid_name', field: 'name' });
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
    input.permanent === true || input.expiryDays === 'permanent' || input.validity === 'permanent'
  );
  const rateLimit = normalizeMcpRateLimit(input.rateLimit);
  const toolScope = normalizeToolScope(input.toolScope);
  // 2.5.0：外部资源/聚合的非空工具范围必须存在且已启用；由调用方注入校验器。
  if (typeof validateToolScope === 'function' && toolScope.length) validateToolScope(toolScope);
  const generated = generateToken();
  const createdAt = nowIso();
  const result = db
    .prepare(
      `INSERT INTO mcp_tokens
        (name, endpoint_type, endpoint_id, profile, token_hash, token_prefix,
         scopes, tool_scope, rate_limit, expires_at, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'read', ?, ?, ?, 1, ?)`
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
      createdAt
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
    'UPDATE mcp_tokens SET token_prefix = ?, token_hash = ?, revoked_at = NULL, enabled = 1 WHERE id = ?'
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
    db.prepare('UPDATE mcp_tokens SET revoked_at = ?, enabled = 0 WHERE id = ?').run(nowIso(), row.id);
  }
  return publicTokenRow(getMcpTokenRow(row.id));
}

export function revokeEndpointTokens(endpointType, endpointId) {
  const rows = db
    .prepare(
      'SELECT id FROM mcp_tokens WHERE endpoint_type = ? AND endpoint_id = ? AND revoked_at IS NULL'
    )
    .all(endpointType, endpointId);
  const now = nowIso();
  for (const row of rows) {
    db.prepare('UPDATE mcp_tokens SET revoked_at = ?, enabled = 0 WHERE id = ?').run(now, row.id);
  }
  return rows.map((row) => Number(row.id));
}

/**
 * 只接受 `Authorization: Bearer`。
 * 返回 { ok:true, token } 或 { ok:false, reason }。
 */
export function authenticateMcpRequest(req) {
  const header = String(req?.headers?.authorization || '');
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match) return { ok: false, reason: 'unauthorized' };
  const hash = hashToken(match[1]);
  const row = db.prepare('SELECT * FROM mcp_tokens WHERE token_hash = ?').get(hash);
  if (!row) return { ok: false, reason: 'unauthorized' };
  if (row.revoked_at || Number(row.enabled) === 0) return { ok: false, reason: 'unauthorized' };
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    return { ok: false, reason: 'token_expired' };
  }
  if (match[1].slice(0, MCP_TOKEN_PREFIX_LENGTH) !== row.token_prefix) {
    return { ok: false, reason: 'unauthorized' };
  }
  return { ok: true, token: row };
}

export function touchMcpToken(id) {
  const now = Date.now();
  const previous = lastUsedMemo.get(id) || 0;
  if (now - previous < 60_000) return;
  lastUsedMemo.set(id, now);
  try {
    db.prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?').run(nowIso(), id);
  } catch {
    /* 最近使用时间不影响请求 */
  }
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
