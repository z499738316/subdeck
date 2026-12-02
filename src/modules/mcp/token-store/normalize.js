import crypto from 'node:crypto';
import { HttpError } from '../../../errors.js';
import { MCP_PROFILE_DEFS } from '../../../mcp-server.js';
import { generateAccessToken } from '../../../shared/token-format.js';

export const MCP_TOKEN_PREFIX_LENGTH = 12;
export const MCP_TOKEN_RATE_DEFAULT = 60;
export const MCP_TOKEN_RATE_MIN = 1;
export const MCP_TOKEN_RATE_MAX = 600;
export const MCP_TOKEN_NAME_MAX = 64;
export const MCP_ENDPOINT_TYPES = ['resource', 'aggregation'];

export const PROFILE_KEYS = new Set(MCP_PROFILE_DEFS.map((item) => item.key));

export function nowIso() {
  return new Date().toISOString();
}

export function hashToken(plain) {
  return crypto.createHash('sha256').update(String(plain)).digest('hex');
}

/** 新 Token 统一为 `sk-` + 48 位 base62；前缀仍取明文前 12 位（认证口径不变）。 */
export function generateToken() {
  const plain = generateAccessToken();
  return { plain, prefix: plain.slice(0, MCP_TOKEN_PREFIX_LENGTH), hash: hashToken(plain) };
}

export function normalizeMcpRateLimit(value) {
  const number = Number(value ?? MCP_TOKEN_RATE_DEFAULT);
  if (!Number.isInteger(number) || number < MCP_TOKEN_RATE_MIN || number > MCP_TOKEN_RATE_MAX) {
    throw new HttpError(400, `每分钟限流必须在 ${MCP_TOKEN_RATE_MIN}–${MCP_TOKEN_RATE_MAX} 之间`, {
      code: 'invalid_rate_limit',
      field: 'rateLimit',
    });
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
