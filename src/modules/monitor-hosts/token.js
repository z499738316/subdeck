import crypto from 'node:crypto';
import {
  assertSecretKeyAvailable,
  decryptSecret,
  encryptSecret,
  randomBase62,
  safeEqual,
} from '../../infra/crypto.js';
import { db } from '../../db.js';

/*
 * 主机上报凭据（hk_）的唯一实现。
 *
 * - 生成：`hk_` + 32 位 base62（拒绝采样），仅字母数字，总长 35；
 * - 存储：AES-256-GCM 密文（token_cipher）+ SHA-256 查找哈希（token_hash，UNIQUE）
 *   + 末 4 位提示（token_hint），数据库不落明文；
 * - 查找：按哈希取单条，再解密后 safeEqual 复核，避免内容差异带来可测时序；
 * - secret.key 缺失且库里已有密文时拒绝加密/解密，返回可操作错误，不静默换 key。
 */

export const HOST_TOKEN_PREFIX = 'hk_';
export const HOST_TOKEN_BODY_LENGTH = 32;
export const HOST_TOKEN_PATTERN = /^hk_[A-Za-z0-9]{32,}$/;
export const HOST_SECRET_ERROR_MESSAGE =
  '本地密钥 secret.key 缺失或不可用，无法解密主机凭据；请恢复 secret.key 备份后重试';

export function generateHostToken() {
  return `${HOST_TOKEN_PREFIX}${randomBase62(HOST_TOKEN_BODY_LENGTH)}`;
}

export function hashHostToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function hostTokenHint(token) {
  return String(token).slice(-4);
}

/** 列表/卡片只展示 `hk_••••1a2b`，完整 token 不进列表响应。 */
export function maskHostToken(hint) {
  return `${HOST_TOKEN_PREFIX}••••${String(hint || '')}`;
}

/** 只接受 `Authorization: Bearer hk_...`；Cookie/query/其他头一律不认。 */
export function extractBearerHostToken(req) {
  const raw = req?.headers?.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (typeof header !== 'string') return null;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  if (!match) return null;
  return HOST_TOKEN_PATTERN.test(match[1]) ? match[1] : null;
}

function secretKeyError() {
  const error = new Error(HOST_SECRET_ERROR_MESSAGE);
  error.code = 'SECRET_KEY_MISSING';
  return error;
}

/**
 * 加密前确认 secret.key 与已保存密文一致。
 *
 * 服务启动时 lifecycle 会调用 getSecretKey()；若 secret.key 被删除，启动阶段会静默
 * 生成新 key。此时仅看「文件存在」不够：先用 assertSecretKeyAvailable 拒绝缺失密钥，
 * 再用一条已有密文验证当前 key 能否解密，不匹配就拒绝加密/轮换，避免旧 token 被
 * 永久覆盖成不可恢复。
 */
function assertHostSecretKey() {
  const sample = db
    .prepare("SELECT token_cipher FROM hosts WHERE token_cipher <> '' LIMIT 1")
    .get()?.token_cipher;
  // 全新实例（没有任何主机密文）允许生成首份 secret.key。
  if (!sample) return;
  try {
    assertSecretKeyAvailable();
  } catch {
    throw secretKeyError();
  }
  if (decryptSecret(sample) === null) throw secretKeyError();
}

/** 加密并派生查找信息；密钥缺失/不匹配且有既有密文时抛 SECRET_KEY_MISSING。 */
export function protectHostToken(token) {
  assertHostSecretKey();
  return {
    cipher: encryptSecret(token),
    hash: hashHostToken(token),
    hint: hostTokenHint(token),
  };
}

/** 解出完整 token；密钥缺失、密文损坏或 key 不匹配统一抛可操作错误。 */
export function revealHostToken(row) {
  try {
    assertSecretKeyAvailable();
  } catch {
    throw secretKeyError();
  }
  const plain = decryptSecret(row.token_cipher);
  if (typeof plain !== 'string' || !plain) throw secretKeyError();
  return plain;
}

/** 按哈希单条查找 + 解密复核；不存在返回 null，key 不可用抛 SECRET_KEY_MISSING。 */
export function findHostByToken(token) {
  const row = db.prepare('SELECT * FROM hosts WHERE token_hash = ?').get(hashHostToken(token));
  if (!row) return null;
  const plain = revealHostToken(row);
  return safeEqual(plain, token) ? row : null;
}
