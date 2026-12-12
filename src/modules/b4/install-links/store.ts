import type { PlatformDatabase, SqlRow } from '../../../types/db.js';
import { randomBase62, safeEqualText, sha256Hex } from '../../../shared/base62.js';

/*
 * 3.0-B4 一次性安装短链接存储（注入 db/clock）。
 *
 * - id 为 32 位 base62（约 190 bit），数据库只存 SHA-256；
 * - 行绑定 host_id 与生成时的 token_hash：token 轮换后哈希不再匹配即失效；
 * - 首次 GET 在 BEGIN IMMEDIATE 事务里原子消费；失败返回原因，由公开处理器统一 404；
 * - 同一主机重新生成时删除旧行，保证同时只有 1 个有效链接。
 */

export const INSTALL_LINK_TTL_MS = 30 * 60 * 1000;
export const INSTALL_LINK_ID_LENGTH = 32;
export const INSTALL_LINK_ID_PATTERN = /^[A-Za-z0-9]{16,64}$/;

export type RedeemFailureReason = 'not_found' | 'used' | 'expired' | 'token_mismatch';

export interface RedeemSuccess {
  ok: true;
  hostId: number;
  baseUrl: string;
}

export interface RedeemFailure {
  ok: false;
  reason: RedeemFailureReason;
}

export type RedeemResult = RedeemSuccess | RedeemFailure;

export interface CreateInstallLinkInput {
  hostId: number;
  tokenHash: string;
  baseUrl: string;
}

export interface CreatedInstallLink {
  id: string;
  expiresAtMs: number;
}

export interface InstallLinkStore {
  deleteStaleInstallLinks(referenceMs?: number): number;
  createInstallLinkRow(input: CreateInstallLinkInput): CreatedInstallLink;
  redeemInstallLink(id: string): RedeemResult;
  deleteInstallLinksForHost(hostId: number): void;
  countLinks(): number;
}

interface RedeemRow extends SqlRow {
  host_id: number;
  token_hash: string;
  base_url: string;
  expires_ms: number;
  used_ms: number | null;
  host_token_hash: string;
}

function rollbackQuietly(db: PlatformDatabase): void {
  try {
    db.exec('ROLLBACK');
  } catch {
    /* 事务未开启或已结束 */
  }
}

export function deleteStaleInstallLinks(db: PlatformDatabase, referenceMs: number): number {
  const now = Math.floor(referenceMs);
  const result = db
    .prepare('DELETE FROM host_install_links WHERE used_ms IS NOT NULL OR expires_ms <= ?')
    .run(now);
  return Number(result.changes || 0);
}

export function createInstallLinkRow(
  db: PlatformDatabase,
  nowMs: number,
  { hostId, tokenHash, baseUrl }: CreateInstallLinkInput,
): CreatedInstallLink {
  const id = randomBase62(INSTALL_LINK_ID_LENGTH);
  const created = Math.floor(nowMs);
  const expires = created + INSTALL_LINK_TTL_MS;
  db.exec('BEGIN IMMEDIATE');
  try {
    deleteStaleInstallLinks(db, created);
    db.prepare('DELETE FROM host_install_links WHERE host_id = ?').run(hostId);
    db.prepare(
      `INSERT INTO host_install_links
         (id_hash, host_id, token_hash, base_url, created_ms, expires_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(sha256Hex(id), hostId, tokenHash, baseUrl, created, expires);
    db.exec('COMMIT');
  } catch (error) {
    rollbackQuietly(db);
    throw error;
  }
  return { id, expiresAtMs: expires };
}

function redeemFailure(db: PlatformDatabase, reason: RedeemFailureReason): RedeemFailure {
  rollbackQuietly(db);
  return { ok: false, reason };
}

function consumeRow(db: PlatformDatabase, idHash: string, now: number) {
  return db
    .prepare(
      `UPDATE host_install_links SET used_ms = ?
        WHERE id_hash = ? AND used_ms IS NULL AND expires_ms > ?`,
    )
    .run(now, idHash, now);
}

function findRedeemableRow(db: PlatformDatabase, idHash: string): RedeemRow | null {
  const row = db
    .prepare(
      `SELECT l.host_id, l.token_hash, l.base_url, l.expires_ms, l.used_ms,
              h.token_hash AS host_token_hash
         FROM host_install_links l
         JOIN hosts h ON h.id = l.host_id
        WHERE l.id_hash = ?`,
    )
    .get(idHash) as RedeemRow | undefined;
  return row ?? null;
}

export function redeemInstallLink(db: PlatformDatabase, nowMs: number, id: string): RedeemResult {
  if (typeof id !== 'string' || !INSTALL_LINK_ID_PATTERN.test(id)) {
    return { ok: false, reason: 'not_found' };
  }
  const idHash = sha256Hex(id);
  const now = Math.floor(nowMs);
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = findRedeemableRow(db, idHash);
    if (!row) return redeemFailure(db, 'not_found');
    if (row.used_ms !== null) return redeemFailure(db, 'used');
    if (Number(row.expires_ms) <= now) return redeemFailure(db, 'expired');
    if (!safeEqualText(String(row.token_hash), String(row.host_token_hash))) {
      return redeemFailure(db, 'token_mismatch');
    }
    if (Number(consumeRow(db, idHash, now).changes) !== 1) return redeemFailure(db, 'used');
    db.exec('COMMIT');
    return { ok: true, hostId: row.host_id, baseUrl: row.base_url };
  } catch (error) {
    rollbackQuietly(db);
    throw error;
  }
}

export function deleteInstallLinksForHost(db: PlatformDatabase, hostId: number): void {
  db.prepare('DELETE FROM host_install_links WHERE host_id = ?').run(Number(hostId));
}

export function countInstallLinks(db: PlatformDatabase): number {
  const row = db.prepare('SELECT COUNT(*) AS count FROM host_install_links').get() as {
    count: number;
  };
  return Number(row.count);
}

export function createInstallLinkStore({
  db,
  clock = Date.now,
}: {
  db: PlatformDatabase;
  clock?: () => unknown;
}): InstallLinkStore {
  if (!db) throw new Error('createInstallLinkStore 需要 db');
  const nowMs = () => Number(clock());
  return {
    deleteStaleInstallLinks: (referenceMs = nowMs()) => deleteStaleInstallLinks(db, referenceMs),
    createInstallLinkRow: (input) => createInstallLinkRow(db, nowMs(), input),
    redeemInstallLink: (id) => redeemInstallLink(db, nowMs(), id),
    deleteInstallLinksForHost: (hostId) => deleteInstallLinksForHost(db, hostId),
    countLinks: () => countInstallLinks(db),
  };
}

/** 从服务器路径中取出链接 id；只接受 4.1 的 `/install/<id>`（旧 `/i/<id>` 已 404）。 */
export function installLinkIdFromPath(pathname: unknown): string | null {
  if (typeof pathname !== 'string') return null;
  const match = /^\/install\/([^/]*)$/.exec(pathname);
  return match && INSTALL_LINK_ID_PATTERN.test(match[1]) ? match[1] : null;
}
