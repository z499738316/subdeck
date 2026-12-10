import crypto from 'node:crypto';

/*
 * base62 随机串与常量时间比较（B4 共用纯工具）。
 * 主机 token（hk_）与一次性短链 id 都用 32 位 base62；两者都不落明文。
 */

const BASE62_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE62_MIN = Math.floor(256 / BASE62_ALPHABET.length) * BASE62_ALPHABET.length;

/**
 * 拒绝采样生成 base62；结果只含字母数字。
 */
export function randomBase62(length: number): string {
  const size = Number(length);
  if (!Number.isSafeInteger(size) || size <= 0) throw new RangeError('length 必须是正整数');
  let out = '';
  while (out.length < size) {
    const bytes = crypto.randomBytes(Math.max(8, size - out.length + 8));
    for (const byte of bytes) {
      if (byte >= BASE62_MIN) continue;
      out += BASE62_ALPHABET[byte % BASE62_ALPHABET.length];
      if (out.length === size) break;
    }
  }
  return out;
}

/**
 * 字符串的 SHA-256 十六进制摘要。
 */
export function sha256Hex(value: unknown): string {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

/**
 * 常量时间比较；长度不同直接 false。
 */
export function safeEqualText(left: unknown, right: unknown): boolean {
  const a = Buffer.from(String(left ?? ''));
  const b = Buffer.from(String(right ?? ''));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
