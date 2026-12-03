import crypto from 'node:crypto';
import { db } from '../../db.js';
import { randomBase62, safeEqual } from '../../infra/crypto.js';

/*
 * 一次性安装短链接的存储与兑换（2.8.1）。
 *
 * - id 为 32 位 base62（约 190 bit，远高于 128 bit），只出现在链接、响应与
 *   管理员内存里；数据库只存 SHA-256，不存完整 id、链接或 token 明文。
 * - 行绑定 host_id 与生成时的 token_hash：token 轮换后哈希不再匹配即失效；
 *   删除主机级联删除行。
 * - 首次 GET 在 BEGIN IMMEDIATE 事务里原子消费；已用/过期/未知统一返回 null，
 *   由调用方写一致的 404。
 * - 同一主机重新生成时删除旧行，保证同时只有 1 个有效链接。
 * - 已用/过期行保留最多 1 小时后清理（由每小时保留任务与生成时顺手清理）。
 */

export const INSTALL_LINK_TTL_MS = 30 * 60 * 1000;
export const INSTALL_LINK_RETENTION_MS = 60 * 60 * 1000;
export const INSTALL_LINK_ID_LENGTH = 32;
export const INSTALL_LINK_ID_PATTERN = /^[A-Za-z0-9]{16,64}$/;

export function newInstallLinkId() {
  return randomBase62(INSTALL_LINK_ID_LENGTH);
}

export function hashInstallLinkId(id) {
  return crypto.createHash('sha256').update(String(id)).digest('hex');
}

function rollbackQuietly() {
  try {
    db.exec('ROLLBACK');
  } catch {
    /* 事务未开启或已结束 */
  }
}

/** 删除已用或过期超过保留窗口的行；返回删除条数。 */
export function deleteStaleInstallLinks(nowMs = Date.now()) {
  const cutoffMs = Math.floor(nowMs) - INSTALL_LINK_RETENTION_MS;
  const result = db
    .prepare(
      `DELETE FROM host_install_links
        WHERE (used_ms IS NOT NULL AND used_ms < ?)
           OR expires_ms < ?`,
    )
    .run(cutoffMs, cutoffMs);
  return Number(result.changes || 0);
}

/** 生成新链接：先删除同主机旧行（含未使用），再写入 id 哈希、基地址与 TTL。 */
export function createInstallLinkRow({ hostId, tokenHash, baseUrl, nowMs = Date.now() }) {
  const id = newInstallLinkId();
  const created = Math.floor(nowMs);
  const expires = created + INSTALL_LINK_TTL_MS;
  db.exec('BEGIN IMMEDIATE');
  try {
    deleteStaleInstallLinks(created);
    db.prepare('DELETE FROM host_install_links WHERE host_id = ?').run(hostId);
    db.prepare(
      `INSERT INTO host_install_links
         (id_hash, host_id, token_hash, base_url, created_ms, expires_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(hashInstallLinkId(id), hostId, tokenHash, baseUrl, created, expires);
    db.exec('COMMIT');
  } catch (error) {
    rollbackQuietly();
    throw error;
  }
  return { id, expiresAtMs: expires };
}

/**
 * 原子兑换：校验未用/未过期/token 未轮换后标记已用。
 * 失败返回 null（调用方统一 404）；成功返回 { hostId }。
 */
export function redeemInstallLink(id, nowMs = Date.now()) {
  if (typeof id !== 'string' || !INSTALL_LINK_ID_PATTERN.test(id)) return null;
  const idHash = hashInstallLinkId(id);
  const now = Math.floor(nowMs);
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db
      .prepare(
        `SELECT l.host_id, l.token_hash, l.base_url, l.expires_ms, l.used_ms,
                h.token_hash AS host_token_hash
           FROM host_install_links l
           JOIN hosts h ON h.id = l.host_id
          WHERE l.id_hash = ?`,
      )
      .get(idHash);
    const valid =
      row &&
      row.used_ms === null &&
      Number(row.expires_ms) > now &&
      safeEqual(String(row.token_hash), String(row.host_token_hash));
    if (!valid) {
      rollbackQuietly();
      return null;
    }
    const consumed = db
      .prepare(
        `UPDATE host_install_links SET used_ms = ?
          WHERE id_hash = ? AND used_ms IS NULL AND expires_ms > ?`,
      )
      .run(now, idHash, now);
    if (Number(consumed.changes) !== 1) {
      rollbackQuietly();
      return null;
    }
    db.exec('COMMIT');
    return { hostId: row.host_id, baseUrl: row.base_url };
  } catch (error) {
    rollbackQuietly();
    throw error;
  }
}

/** 从服务器路径中取出链接 id；仅接受 `/i/<id>` 形态。 */
export function installLinkIdFromPath(pathname) {
  if (typeof pathname !== 'string') return null;
  const match = /^\/i\/([^/]*)$/.exec(pathname);
  return match && INSTALL_LINK_ID_PATTERN.test(match[1]) ? match[1] : null;
}

export function deleteInstallLinksForHost(hostId) {
  db.prepare('DELETE FROM host_install_links WHERE host_id = ?').run(hostId);
}
