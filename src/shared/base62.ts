import crypto from 'node:crypto';
import { customRandom } from 'nanoid';

/*
 * base62 随机串与常量时间比较（B4 共用纯工具）。
 * 主机 token（hk_）与一次性短链 id 都用 32 位 base62；两者都不落明文。
 * 随机采样由 nanoid customRandom 承担：以 node:crypto randomBytes 为随机源，
 * 按拒绝采样丢弃会造成取模偏置的字节，不使用非密码学随机。
 */

const BASE62_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const generateBase62 = customRandom(BASE62_ALPHABET, 1, (bytes) => crypto.randomBytes(bytes));

/**
 * 生成 base62 随机串；结果只含字母数字，要求正整数长度。
 */
export function randomBase62(length: number): string {
  const size = Number(length);
  if (!Number.isSafeInteger(size) || size <= 0) throw new RangeError('length 必须是正整数');
  return generateBase62(size);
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
