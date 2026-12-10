/*
 * 凭据哈希与密钥掩码叶子实现（3.0-B3a）。
 *
 * 由 src/infra/crypto.js 与 3.0 auth/settings 服务共用，保证密码哈希、随机
 * 令牌与掩码规则只有一份实现；本文件不 import 旧 db/paths，可在 3.0 数据
 * 路径安全引用。存储格式与 2.10.2 完全一致：
 * - 密码：scrypt$<salt hex>$<hash hex>
 * - 令牌：随机字节的 base64url
 */
import crypto from 'node:crypto';

/**
 * @param {number} [bytes]
 * @returns {string}
 */
export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

/**
 * scrypt 密码哈希，存储格式：scrypt$<salt>$<hash>
 * @param {string} password
 * @returns {Promise<string>}
 */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 64, (err, derived) =>
      err ? reject(err) : resolve(derived),
    );
  });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/**
 * @param {string} password
 * @param {string} [stored]
 * @returns {Promise<boolean>}
 */
export async function verifyPassword(password, stored) {
  if (!stored) return false;
  const [scheme, saltHex, hashHex] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (expected.length === 0) return false;
  const actual = await new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, expected.length, (err, derived) =>
      err ? reject(err) : resolve(derived),
    );
  });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/**
 * @param {string} [value]
 * @returns {string}
 */
export function maskSecret(value) {
  if (!value) return '';
  if (value.length <= 8) return '****';
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}
