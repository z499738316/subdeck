/*
 * TOTP（RFC 6238）与 Base32：管理员两步验证的唯一实现。
 * 通用 Base32 编解码、HMAC/时间步校验与随机密钥由 otplib 承担；
 * 这里只保留输入归一化（大小写/空白/等号填充）、错误映射与兼容参数。
 * 不写日志、不返回中间值；验证码比较由库的常量时间实现完成。
 */
import {
  createGuardrails,
  generateSecret,
  generateSync,
  NobleCryptoPlugin,
  ScureBase32Plugin,
  verifySync,
} from 'otplib';

export const TOTP_STEP_MS = 30_000;
export const TOTP_DIGITS = 6;
export const TOTP_ISSUER = 'Sub-Deck';

const base32Plugin = new ScureBase32Plugin();
const cryptoPlugin = new NobleCryptoPlugin();
/*
 * otplib 默认要求密钥至少 16 字节，会拒绝旧数据里短于 16 字节的非空密钥；
 * 这里保留空密钥/非法 Base32 拒绝，同时兼容既有非空短密钥。
 */
const GUARDRAILS = createGuardrails({ MIN_SECRET_BYTES: 1, MAX_SECRET_BYTES: 1024 });

/** Base32 编码（大写字表、无填充），与旧实现逐字符兼容。 */
export function base32Encode(buffer: Uint8Array): string {
  return base32Plugin.encode(buffer, { padding: false });
}

/** Base32 解码：兼容旧式大小写/空白/等号填充，非法输入映射为固定错误。 */
export function base32Decode(text: unknown): Buffer {
  const clean = String(text ?? '')
    .toUpperCase()
    .replace(/[\s=]+/g, '');
  try {
    return Buffer.from(base32Plugin.decode(clean));
  } catch {
    // 库错误可能带输入字符片段，统一映射为固定错误，不回显密钥内容。
    throw new Error('invalid base32');
  }
}

/** 生成 160 位随机密钥，Base32 编码后可直接录入验证器。 */
export function generateTotpSecret(): string {
  return generateSecret({ length: 20, crypto: cryptoPlugin, base32: base32Plugin });
}

function decodeNonEmptySecret(secret: unknown): Buffer {
  const key = base32Decode(secret);
  if (key.length === 0) throw new Error('invalid base32');
  return key;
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
  const key = decodeNonEmptySecret(secret);
  return generateSync({
    secret: key,
    crypto: cryptoPlugin,
    base32: base32Plugin,
    guardrails: GUARDRAILS,
    algorithm: 'sha1',
    digits: Number(digits),
    period: Number(stepMs) / 1000,
    epoch: Number(timestamp) / 1000,
  });
}

/** 返回命中的时间步（counter）；格式不符/未命中/异常返回 null。 */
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
  try {
    const text = String(code ?? '').replace(/[\s-]/g, '');
    const digitCount = Number(digits);
    const windowSteps = Number(window);
    if (!Number.isSafeInteger(digitCount) || digitCount < 1) return null;
    if (!Number.isSafeInteger(windowSteps) || windowSteps < 0) return null;
    if (!new RegExp(`^\\d{${digitCount}}$`).test(text)) return null;
    const key = base32Decode(secret);
    if (key.length === 0) return null;
    const period = Number(stepMs) / 1000;
    const epoch = Number(timestamp) / 1000;
    const result = verifySync({
      secret: key,
      token: text,
      crypto: cryptoPlugin,
      base32: base32Plugin,
      guardrails: GUARDRAILS,
      algorithm: 'sha1',
      digits: digitCount,
      period,
      epoch,
      epochTolerance: windowSteps * period,
      t0: 0,
    });
    if (!result.valid) return null;
    // verifySync 的联合类型包含 HOTP 分支；TOTP 运行期结果总带 timeStep。
    return 'timeStep' in result ? result.timeStep : Math.floor(epoch / period) + result.delta;
  } catch {
    // 任意解码/参数/校验异常均按未命中处理，不泄露密钥或验证码。
    return null;
  }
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
