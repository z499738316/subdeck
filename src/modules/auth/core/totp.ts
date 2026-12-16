/*
 * TOTP（RFC 6238）与 Base32：管理员两步验证的唯一实现。
 * 只使用 node:crypto；验证码比较用 timingSafeEqual，不写日志、不返回中间值。
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_STEP_MS = 30_000;
export const TOTP_DIGITS = 6;
export const TOTP_ISSUER = 'Sub-Deck';

export function base32Encode(buffer: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(text: unknown): Buffer {
  const clean = String(text ?? '')
    .toUpperCase()
    .replace(/[\s=]+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error('invalid base32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** 生成 160 位随机密钥，Base32 编码后可直接录入验证器。 */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

function hotp(key: Buffer, counter: number, digits: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(Math.max(0, Math.trunc(counter))));
  const digest = createHmac('sha1', key).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return String(code).padStart(digits, '0');
}

interface TotpOptions {
  timestamp?: unknown;
  stepMs?: number;
  digits?: number;
}

interface FindTotpOptions extends TotpOptions {
  window?: number;
}

export function totpCode(
  secret: unknown,
  { timestamp = Date.now(), stepMs = TOTP_STEP_MS, digits = TOTP_DIGITS }: TotpOptions = {},
): string {
  return hotp(base32Decode(secret), Math.floor(Number(timestamp) / stepMs), digits);
}

/** 返回命中的时间步（counter）；格式不符/未命中返回 null。 */
export function findTotpStep(
  secret: unknown,
  code: unknown,
  {
    timestamp = Date.now(),
    stepMs = TOTP_STEP_MS,
    digits = TOTP_DIGITS,
    window = 1,
  }: FindTotpOptions = {},
): number | null {
  const text = String(code ?? '').replace(/[\s-]/g, '');
  if (!new RegExp(`^\\d{${digits}}$`).test(text)) return null;
  let key: Buffer;
  try {
    key = base32Decode(secret);
  } catch {
    return null;
  }
  if (key.length === 0) return null;
  const counter = Math.floor(Number(timestamp) / stepMs);
  for (let offset = -window; offset <= window; offset += 1) {
    const expected = hotp(key, counter + offset, digits);
    const left = Buffer.from(expected);
    const right = Buffer.from(text);
    if (left.length === right.length && timingSafeEqual(left, right)) return counter + offset;
  }
  return null;
}

/** 允许 ±1 个时间步，吸收客户端时钟轻微偏移；格式不符直接 false。 */
export function verifyTotp(secret: unknown, code: unknown, options: FindTotpOptions = {}): boolean {
  return findTotpStep(secret, code, options) !== null;
}

export function otpauthUrl({
  issuer = TOTP_ISSUER,
  account,
  secret,
}: {
  issuer?: string;
  account?: unknown;
  secret?: string;
}): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(String(account || 'admin'))}`;
  const params = new URLSearchParams({
    secret: String(secret || ''),
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_MS / 1000),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
