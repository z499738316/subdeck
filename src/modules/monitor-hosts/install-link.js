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
 * - 已用/过期行由每小时清理任务删除（最长约 1 小时残留）；生成新链接时也顺手清理。
 */

export const INSTALL_LINK_TTL_MS = 30 * 60 * 1000;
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

/** 删除所有已用或已过期的行；清理任务每小时执行，残留最长约 1 小时。 */
export function deleteStaleInstallLinks(nowMs = Date.now()) {
  const now = Math.floor(nowMs);
  const result = db
    .prepare('DELETE FROM host_install_links WHERE used_ms IS NOT NULL OR expires_ms <= ?')
    .run(now);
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

/** 兑换失败原因，供内部审计使用；对公开响应仍是统一 404。 */
export const INSTALL_LINK_REDEEM_RESULTS = Object.freeze([
  'success',
  'not_found',
  'used',
  'expired',
  'token_mismatch',
]);

function redeemFailure(reason) {
  try {
    db.exec('ROLLBACK');
  } catch {
    /* 事务未开启或已结束 */
  }
  return { ok: false, reason };
}

/**
 * 原子兑换：校验未用/未过期/token 未轮换后标记已用。
 * 失败返回 { ok:false, reason }（调用方统一 404；除 not_found 外写审计）；成功返回
 * { ok:true, hostId, baseUrl }。reason 优先级 used > expired > token_mismatch。
 */
export function redeemInstallLink(id, nowMs = Date.now()) {
  if (typeof id !== 'string' || !INSTALL_LINK_ID_PATTERN.test(id)) {
    return { ok: false, reason: 'not_found' };
  }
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
    if (!row) return redeemFailure('not_found');
    if (row.used_ms !== null) return redeemFailure('used');
    if (Number(row.expires_ms) <= now) return redeemFailure('expired');
    if (!safeEqual(String(row.token_hash), String(row.host_token_hash))) {
      return redeemFailure('token_mismatch');
    }
    const consumed = db
      .prepare(
        `UPDATE host_install_links SET used_ms = ?
          WHERE id_hash = ? AND used_ms IS NULL AND expires_ms > ?`,
      )
      .run(now, idHash, now);
    if (Number(consumed.changes) !== 1) {
      return redeemFailure('used');
    }
    db.exec('COMMIT');
    return { ok: true, hostId: row.host_id, baseUrl: row.base_url };
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务未开启或已结束 */
    }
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
