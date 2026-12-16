import crypto from 'node:crypto';

// E2E 专用 RFC 6238 TOTP 生成（与后端 HMAC-SHA1 / 30s / 6 位一致）。
// 密钥与验证码只在测试内存中使用，不写日志、不落盘、不进截图。
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Decode(secret: string): Buffer {
  const clean = secret.toUpperCase().replace(/[\s=]+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error('invalid base32 secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function totpCode(secret: string, timestampMs: number = Date.now()): string {
  const counter = Math.floor(timestampMs / 30_000);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', base32Decode(secret)).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

/** 下一个时间步的验证码：避免与启用时已消耗的 lastStep 重放冲突。 */
export function nextTotpCode(secret: string): string {
  return totpCode(secret, Date.now() + 30_000);
}

export function wrongTotpCode(validCode: string): string {
  const value = (Number(validCode) + 1) % 1_000_000;
  return String(Number.isFinite(value) ? value : 111111).padStart(6, '0');
}
