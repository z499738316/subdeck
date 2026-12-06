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

function rollbackQuietly(db) {
  try {
    db.exec('ROLLBACK');
  } catch {
    /* 事务未开启或已结束 */
  }
}

export function deleteStaleInstallLinks(db, referenceMs) {
  const now = Math.floor(referenceMs);
  const result = db
    .prepare('DELETE FROM host_install_links WHERE used_ms IS NOT NULL OR expires_ms <= ?')
    .run(now);
  return Number(result.changes || 0);
}

export function createInstallLinkRow(db, nowMs, { hostId, tokenHash, baseUrl }) {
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

function redeemFailure(db, reason) {
  rollbackQuietly(db);
  return { ok: false, reason };
}

function consumeRow(db, idHash, now) {
  return db
    .prepare(
      `UPDATE host_install_links SET used_ms = ?
        WHERE id_hash = ? AND used_ms IS NULL AND expires_ms > ?`,
    )
    .run(now, idHash, now);
}

function findRedeemableRow(db, idHash) {
  return db
    .prepare(
      `SELECT l.host_id, l.token_hash, l.base_url, l.expires_ms, l.used_ms,
              h.token_hash AS host_token_hash
         FROM host_install_links l
         JOIN hosts h ON h.id = l.host_id
        WHERE l.id_hash = ?`,
    )
    .get(idHash);
}

export function redeemInstallLink(db, nowMs, id) {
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

export function deleteInstallLinksForHost(db, hostId) {
  db.prepare('DELETE FROM host_install_links WHERE host_id = ?').run(Number(hostId));
}

export function countInstallLinks(db) {
  return Number(db.prepare('SELECT COUNT(*) AS count FROM host_install_links').get().count);
}

export function createInstallLinkStore({ db, clock = Date.now }) {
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
export function installLinkIdFromPath(pathname) {
  if (typeof pathname !== 'string') return null;
  const match = /^\/install\/([^/]*)$/.exec(pathname);
  return match && INSTALL_LINK_ID_PATTERN.test(match[1]) ? match[1] : null;
}
