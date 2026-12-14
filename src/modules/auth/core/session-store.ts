/*
 * 会话持久化（auth_sessions）：进程重启后登录态仍有效。
 * DB 只保存 token 的 SHA-256，明文 token 仅存在于 Cookie；滑动续期按 60 秒节流。
 */
import { createHash, randomUUID } from 'node:crypto';
import type { PlatformDatabase } from '../../../types/db.js';
import { SESSION_TTL } from './sessions.js';

const TOUCH_INTERVAL_MS = 60_000;

function hashToken(token: unknown): string {
  return createHash('sha256').update(String(token)).digest('hex');
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

type SessionRow = {
  username: string;
  expires_at: string;
  last_seen_at: string;
};

type SessionStatement = ReturnType<PlatformDatabase['prepare']>;

interface LookupDeps {
  select: SessionStatement;
  remove: SessionStatement;
  touch: SessionStatement;
  now: () => number;
}

function lookupToken(
  { select, remove, touch, now }: LookupDeps,
  token: unknown,
): { username: string; expires: number } | null {
  if (!token) return null;
  const hash = hashToken(token);
  // auth_sessions 的 username/expires_at/last_seen_at 均为 TEXT 列（SQL 行形状边界）。
  const row = select.get(hash) as SessionRow | undefined;
  if (!row) return null;
  const nowMs = now();
  const expires = Date.parse(row.expires_at);
  if (!Number.isFinite(expires) || expires < nowMs) {
    remove.run(hash);
    return null;
  }
  const lastSeen = Date.parse(row.last_seen_at);
  if (!Number.isFinite(lastSeen) || nowMs - lastSeen >= TOUCH_INTERVAL_MS) {
    touch.run(iso(nowMs + SESSION_TTL), iso(nowMs), hash);
  }
  return { username: row.username, expires: nowMs + SESSION_TTL };
}

export function createDbSessions({
  db,
  now = () => Date.now(),
  randomToken,
  getUsername = () => '',
}: {
  db?: PlatformDatabase | null;
  now?: () => number;
  randomToken?: (bytes?: number) => string;
  getUsername?: () => string;
} = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createDbSessions 需要 db');
  const select = db.prepare(
    'SELECT username, expires_at, last_seen_at FROM auth_sessions WHERE token_hash = ?',
  );
  const insert = db.prepare(
    `INSERT INTO auth_sessions (id, token_hash, username, created_at, expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const remove = db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?');
  const touch = db.prepare(
    'UPDATE auth_sessions SET expires_at = ?, last_seen_at = ? WHERE token_hash = ?',
  );
  return {
    create() {
      if (typeof randomToken !== 'function') {
        throw new TypeError('createDbSessions 需要 randomToken');
      }
      const token = randomToken(32);
      const nowMs = now();
      insert.run(
        randomUUID(),
        hashToken(token),
        String(getUsername() || ''),
        iso(nowMs),
        iso(nowMs + SESSION_TTL),
        iso(nowMs),
      );
      return token;
    },
    get: (token: unknown) => lookupToken({ select, remove, touch, now }, token),
    destroy(token: unknown) {
      if (token) remove.run(hashToken(token));
    },
    destroyAll() {
      db.prepare('DELETE FROM auth_sessions').run();
    },
    prune() {
      const result = db.prepare('DELETE FROM auth_sessions WHERE expires_at < ?').run(iso(now()));
      return Number(result.changes) || 0;
    },
  };
}
