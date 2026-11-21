import { db } from '../../../db.js';
import { hashToken, MCP_TOKEN_PREFIX_LENGTH, nowIso } from './normalize.js';

const lastUsedMemo = new Map();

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
