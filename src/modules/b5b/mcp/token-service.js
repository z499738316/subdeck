/*
 * B5b MCP Token 域（注入 db/clock）：格式、哈希、前缀、端点绑定、轮换与吊销。
 * - 新 Token `sk-` + 48 base62（51 字符），库内只存 SHA-256 哈希与 12 位前缀；
 * - 明文只在创建/轮换结果出现一次；公开视图永不含 hash/明文；
 * - 撤销幂等；轮换保留到期且拒绝已撤销；认证只认 Authorization: Bearer。
 * 服务工厂只组装 ctx（含最近使用时间 memo），流程在模块顶层复用。
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../../../infra/errors.js';
import { generateAccessToken } from '../../../shared/token-format.js';
import {
  MCP_ENDPOINT_TYPES,
  MCP_TOKEN_NAME_MAX,
  MCP_TOKEN_PREFIX_LENGTH,
  MCP_TOKEN_RATE_DEFAULT,
  MCP_TOKEN_RATE_MAX,
  MCP_TOKEN_RATE_MIN,
  MCP_TOKEN_SCOPE_MAX,
} from './constants.js';
import { PROFILE_DEFS } from './profiles.js';
import { sanitizeToolName } from './text.js';

const PROFILE_KEY_SET = new Set(PROFILE_DEFS.map((item) => item.key));

export function hashToken(plain) {
  return createHash('sha256').update(String(plain)).digest('hex');
}

function prefixEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

function nowIso(clock) {
  return new Date(Number(clock())).toISOString();
}

/** 缺 secret.key 时 Token 写与其他管理写一致 fail-closed（01 §7.2 固定 503）。 */
function assertCryptoReady(ctx) {
  if (ctx.crypto && ctx.crypto.keyPresent === false) {
    throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  }
}

function parseToolScope(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function tokenStatus(row, nowMs) {
  if (row.revoked_at || Number(row.enabled) === 0) return 'revoked';
  if (row.expires_at && new Date(row.expires_at).getTime() <= Number(nowMs)) return 'expired';
  return 'active';
}

export function publicTokenRow(row, clock) {
  return {
    id: Number(row.id),
    name: row.name,
    endpointType: row.endpoint_type,
    endpointId: Number(row.endpoint_id),
    tokenPrefix: row.token_prefix,
    prefix: row.token_prefix,
    profile: row.profile,
    scope: row.scopes || 'read',
    scopes: row.scopes || 'read',
    toolScope: parseToolScope(row.tool_scope),
    rateLimit: Number(row.rate_limit),
    expiresAt: row.expires_at,
    permanent: !row.expires_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    status: tokenStatus(row, clock()),
    enabled: Number(row.enabled) !== 0,
  };
}

export function tokenSummary(items) {
  const summary = { active: 0, expired: 0, revoked: 0 };
  for (const item of items) summary[item.status] = (summary[item.status] || 0) + 1;
  return summary;
}

function invalidRateLimit() {
  return new HttpError(400, `每分钟限流必须在 ${MCP_TOKEN_RATE_MIN}–${MCP_TOKEN_RATE_MAX} 之间`, {
    code: 'invalid_rate_limit',
    fieldErrors: [{ path: 'body.rateLimit', message: '限流范围不正确' }],
  });
}

function invalidExpiry() {
  return new HttpError(400, '有效期必须是 1–3650 天或永久', {
    code: 'invalid_expiry',
    fieldErrors: [{ path: 'body.expiresInDays', message: '有效期范围不正确' }],
  });
}

function normalizeRateLimit(value) {
  if (value === undefined || value === null) return MCP_TOKEN_RATE_DEFAULT;
  const number = Number(value);
  if (!Number.isInteger(number) || number < MCP_TOKEN_RATE_MIN || number > MCP_TOKEN_RATE_MAX) {
    throw invalidRateLimit();
  }
  return number;
}

function normalizeExpiry(input, clock) {
  if (input.permanent === true) return null;
  const value = input.expiresInDays;
  if (value === undefined || value === null) return null;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw invalidExpiry();
  return new Date(Number(clock()) + days * 24 * 60 * 60 * 1000).toISOString();
}

function normalizeScope(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new HttpError(400, 'toolScope 必须是工具名数组', {
      code: 'invalid_tool_scope',
      fieldErrors: [{ path: 'body.toolScope', message: '必须是字符串数组' }],
    });
  }
  const names = [...new Set(value.map((item) => item.trim()).filter(Boolean))];
  if (names.length > MCP_TOKEN_SCOPE_MAX) {
    throw new HttpError(400, `toolScope 最多 ${MCP_TOKEN_SCOPE_MAX} 项`, {
      code: 'invalid_tool_scope',
      fieldErrors: [{ path: 'body.toolScope', message: '数量过多' }],
    });
  }
  return names;
}

function getRow(ctx, id) {
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) return null;
  return ctx.db.prepare('SELECT * FROM mcp_tokens WHERE id = ?').get(numeric) || null;
}

function authenticate(ctx, rawHeaders = {}) {
  const header = String(rawHeaders.authorization || '');
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match) return { ok: false, reason: 'unauthorized' };
  const plain = match[1];
  const hash = hashToken(plain);
  const row = ctx.db.prepare('SELECT * FROM mcp_tokens WHERE token_hash = ?').get(hash);
  if (!row) return { ok: false, reason: 'unauthorized' };
  if (row.revoked_at || Number(row.enabled) === 0) return { ok: false, reason: 'unauthorized' };
  if (row.expires_at && new Date(row.expires_at).getTime() <= Number(ctx.clock())) {
    return { ok: false, reason: 'token_expired' };
  }
  if (!prefixEqual(plain.slice(0, MCP_TOKEN_PREFIX_LENGTH), row.token_prefix)) {
    return { ok: false, reason: 'unauthorized' };
  }
  return { ok: true, token: row };
}

function touch(ctx, id) {
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) return;
  const now = Number(ctx.clock());
  const previous = ctx.lastUsedMemo.get(numeric) || 0;
  if (now - previous < 60_000) return;
  ctx.lastUsedMemo.set(numeric, now);
  try {
    ctx.db
      .prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?')
      .run(new Date(now).toISOString(), numeric);
  } catch {
    /* 最近使用时间不影响请求 */
  }
}

function listRows(ctx, { endpointType, endpointId } = {}) {
  let sql = 'SELECT * FROM mcp_tokens';
  const params = [];
  if (endpointType !== undefined && endpointId !== undefined) {
    sql += ' WHERE endpoint_type = ? AND endpoint_id = ?';
    params.push(String(endpointType), Number(endpointId));
  }
  sql += ' ORDER BY id DESC';
  return ctx.db.prepare(sql).all(...params);
}

function listTokens(ctx, filter = {}) {
  return listRows(ctx, filter).map((row) => publicTokenRow(row, ctx.clock));
}

function createToken(ctx, input = {}, { endpointType, endpointId, validateToolScope = null } = {}) {
  assertCryptoReady(ctx);
  const name = String(input.name ?? '').trim();
  if (!name || name.length > MCP_TOKEN_NAME_MAX) {
    throw new HttpError(400, 'Token 名称不合法', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.name', message: `名称长度 1–${MCP_TOKEN_NAME_MAX}` }],
    });
  }
  const type = String(endpointType || '');
  if (!MCP_ENDPOINT_TYPES.includes(type)) {
    throw new HttpError(500, '服务器内部错误', { code: 'internal_error' });
  }
  const numericId = Number(endpointId);
  if (!Number.isInteger(numericId) || numericId < 0) {
    throw new HttpError(500, '服务器内部错误', { code: 'internal_error' });
  }
  const profile = String(input.profile ?? 'readonly');
  if (!PROFILE_KEY_SET.has(profile)) {
    throw new HttpError(400, '未知 Profile', {
      code: 'invalid_profile',
      fieldErrors: [{ path: 'body.profile', message: '未知 Profile' }],
    });
  }
  const expiresAt = normalizeExpiry(input, ctx.clock);
  const rateLimit = normalizeRateLimit(input.rateLimit);
  const toolScope = normalizeScope(input.toolScope);
  if (typeof validateToolScope === 'function' && toolScope.length) {
    validateToolScope(toolScope.map((item) => sanitizeToolName(item) || item));
  }
  const plain = generateAccessToken();
  const prefix = plain.slice(0, MCP_TOKEN_PREFIX_LENGTH);
  const result = ctx.db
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
      hashToken(plain),
      prefix,
      JSON.stringify(toolScope),
      rateLimit,
      expiresAt,
      nowIso(ctx.clock),
    );
  return {
    plaintext: plain,
    item: publicTokenRow(getRow(ctx, result.lastInsertRowid), ctx.clock),
  };
}

function rotateToken(ctx, id) {
  const row = getRow(ctx, id);
  if (!row) throw new HttpError(404, 'Token 不存在', { code: 'token_not_found' });
  if (row.revoked_at || Number(row.enabled) === 0) {
    throw new HttpError(400, '已撤销的 Token 不能轮换', { code: 'token_revoked' });
  }
  assertCryptoReady(ctx);
  const plain = generateAccessToken();
  ctx.db
    .prepare(
      'UPDATE mcp_tokens SET token_prefix = ?, token_hash = ?, revoked_at = NULL, enabled = 1 WHERE id = ?',
    )
    .run(plain.slice(0, MCP_TOKEN_PREFIX_LENGTH), hashToken(plain), Number(row.id));
  return {
    plaintext: plain,
    item: publicTokenRow(getRow(ctx, row.id), ctx.clock),
    previousPrefix: row.token_prefix,
  };
}

function revokeToken(ctx, id) {
  const row = getRow(ctx, id);
  if (!row) throw new HttpError(404, 'Token 不存在', { code: 'token_not_found' });
  if (!row.revoked_at) {
    ctx.db
      .prepare('UPDATE mcp_tokens SET revoked_at = ?, enabled = 0 WHERE id = ?')
      .run(nowIso(ctx.clock), Number(row.id));
  }
  return publicTokenRow(getRow(ctx, row.id), ctx.clock);
}

function revokeEndpoint(ctx, endpointType, endpointId) {
  const rows = ctx.db
    .prepare(
      `SELECT id FROM mcp_tokens
        WHERE endpoint_type = ? AND endpoint_id = ? AND revoked_at IS NULL`,
    )
    .all(String(endpointType), Number(endpointId));
  const timestamp = nowIso(ctx.clock);
  for (const row of rows) {
    ctx.db
      .prepare('UPDATE mcp_tokens SET revoked_at = ?, enabled = 0 WHERE id = ?')
      .run(timestamp, Number(row.id));
  }
  return rows.map((row) => Number(row.id));
}

function summaryFor(ctx, filter) {
  return tokenSummary(listTokens(ctx, filter));
}

export function createTokenService({ db, clock = Date.now, crypto = null } = {}) {
  if (!db) throw new Error('createTokenService 需要 db');
  const ctx = { db, clock, crypto, lastUsedMemo: new Map() };
  return {
    hashToken,
    authenticate: (rawHeaders) => authenticate(ctx, rawHeaders),
    touch: (id) => touch(ctx, id),
    listRows: (filter) => listRows(ctx, filter),
    list: (filter) => listTokens(ctx, filter),
    getRow: (id) => getRow(ctx, id),
    get: (id) => {
      const row = getRow(ctx, id);
      return row ? publicTokenRow(row, ctx.clock) : null;
    },
    create: (input, options) => createToken(ctx, input, options),
    rotate: (id) => rotateToken(ctx, id),
    revoke: (id) => revokeToken(ctx, id),
    revokeEndpoint: (endpointType, endpointId) => revokeEndpoint(ctx, endpointType, endpointId),
    summaryFor: (filter) => summaryFor(ctx, filter),
  };
}
