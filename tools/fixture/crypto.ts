// 独立的 AES-256-GCM 实现，显式接收密钥，避免依赖 src/infra/crypto.js 的 DATA_DIR 单例。
// 密文格式必须与生产一致：v1.<iv>.<tag>.<data>（base64url）。
import crypto from 'node:crypto';

export function generateFixtureKey(): Buffer {
  return crypto.randomBytes(32);
}

export function sha256Hex(value: unknown): string {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function sha1Hex(value: unknown): string {
  return crypto.createHash('sha1').update(String(value)).digest('hex');
}

/** 与 src/modules/versions/shared.js 的 stableStringify 逐字节一致，保证版本 hash 可复算。 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    // 外部 JSON 形状边界：按已知对象读取键；不替代调用方的运行期校验。
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function encryptWithKey(key: Buffer, plain: unknown): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function decryptWithKey(key: Buffer, payload: unknown): string | null {
  try {
    const [version, ivB64, tagB64, dataB64] = String(payload).split('.');
    if (version !== 'v1' || !ivB64 || !tagB64 || !dataB64) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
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

const V1_SHAPE = /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export function looksLikeV1Ciphertext(value: unknown): boolean {
  return typeof value === 'string' && V1_SHAPE.test(value);
}
