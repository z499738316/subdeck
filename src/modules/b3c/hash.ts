/* B3c 纯哈希/随机令牌（不 import 旧 infra/crypto，避免 DATA_DIR 单例）。 */
import { createHash, randomBytes } from 'node:crypto';

/** 与旧实现一致：sha1(trim 后的原文) 小写十六进制。 */
export function sha1Hex(value: unknown): string {
  return createHash('sha1')
    .update(String(value ?? '').trim())
    .digest('hex');
}

export function secureToken(bytes = 8): string {
  return randomBytes(bytes).toString('hex');
}

/** 不做 trim 的 SHA-1 十六进制（用于规范化文本的稳定指纹）。 */
export function sha1Text(value: unknown): string {
  return createHash('sha1')
    .update(String(value ?? ''))
    .digest('hex');
}
