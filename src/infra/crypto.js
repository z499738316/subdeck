import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';

// 访问令牌统一格式的唯一实现在 src/shared/token-format.js（scripts 也直接 import）。
export { generateAccessToken, randomBase62 } from '../shared/token-format.js';

const SECRET_FILE = path.join(DATA_DIR, 'secret.key');
let cachedSecret = null;

/**
 * secret.key 是否已存在（不生成、不读取内容）。新模块在解密已有密文前必须先确认，
 * 避免 getSecretKey 在缺失时静默生成新密钥，造成旧密文永久不可恢复。
 */
export function secretKeyExists() {
  if (cachedSecret) return true;
  try {
    return fs.statSync(SECRET_FILE).isFile();
  } catch {
    return false;
  }
}

/** 已有密文时要求密钥文件存在；缺失直接报可操作错误，不静默生成。 */
export function assertSecretKeyAvailable() {
  if (secretKeyExists()) return;
  const error = new Error('本地密钥 secret.key 缺失，无法解密已保存的凭据；请恢复备份后重试');
  error.code = 'SECRET_KEY_MISSING';
  throw error;
}

/** 获取或生成用于加密敏感设置（AI Key）的本地密钥。 */
export function getSecretKey() {
  if (cachedSecret) return cachedSecret;
  let existing = null;
  try {
    existing = fs.readFileSync(SECRET_FILE);
  } catch (err) {
    // 只有“文件不存在”才生成新密钥；权限/IO 错误必须暴露。
    if (err?.code !== 'ENOENT') throw err;
  }
  if (existing) {
    if (existing.length === 32) {
      cachedSecret = existing;
      return existing;
    }
    /*
     * 文件存在但长度异常时不能静默覆盖：新密钥会让已保存的 AI Key
     * 无法解密，并使所有 sdv1 视频签名同时失效。直接报错，要求人工恢复。
     */
    throw new Error(
      `本地密钥文件 ${SECRET_FILE} 长度异常（${existing.length} 字节，应为 32 字节）；` +
        '为避免覆盖后导致已保存的 AI Key 与视频链接失效，服务已停止初始化，请恢复备份或人工处理',
    );
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(SECRET_FILE, key, { mode: 0o600 });
  cachedSecret = key;
  return key;
}

export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex');
}

/** scrypt 密码哈希，存储格式：scrypt$<salt>$<hash> */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 64, (err, derived) =>
      err ? reject(err) : resolve(derived),
    );
  });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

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

/** AES-256-GCM 加密，用于持久化 AI Key。 */
export function encryptSecret(plain) {
  const key = getSecretKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function decryptSecret(payload) {
  try {
    const [version, ivB64, tagB64, dataB64] = String(payload).split('.');
    if (version !== 'v1' || !ivB64 || !tagB64 || !dataB64) return null;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getSecretKey(),
      Buffer.from(ivB64, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const out = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64url')),
      decipher.final(),
    ]);
    return out.toString('utf8');
  } catch {
    return null;
  }
}

export function maskSecret(value) {
  if (!value) return '';
  if (value.length <= 8) return '****';
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}
