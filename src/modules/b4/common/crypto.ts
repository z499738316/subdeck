import { HttpError } from '../../../infra/errors.js';
import {
  decryptCiphertext,
  encryptCiphertext,
  inspectSecretKeyFile,
} from '../../../platform/crypto.js';

/*
 * B4 平台加密适配：只读加载与当前 3.0 库配对的 secret.key，缺失时不生成。
 *
 * 与 B3b 的 createB3bCrypto 同口径（AES-256-GCM v1），但对外提供 B4 需要的语义：
 * - keyPresent：是否加载到 32 字节 key（缺失/不可读都为 false，不抛到装配层）；
 * - encrypt：缺 key 抛 503 unavailable（固定安全文案，由 B1 错误出口输出）；
 * - decrypt：缺 key/密文损坏返回 null（调用方按固定文案处理，不泄漏原因）。
 */
export interface B4Crypto {
  keyPresent: boolean;
  encrypt(plain: unknown): string;
  decrypt(payload: string): string | null;
}

export function createB4Crypto(keyPath = ''): B4Crypto {
  let key: Buffer | null = null;
  if (keyPath) {
    try {
      const state = inspectSecretKeyFile(keyPath);
      key = state.present && state.valid ? state.key : null;
    } catch {
      key = null;
    }
  }
  return {
    keyPresent: Boolean(key),
    encrypt(plain) {
      if (!key) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
      return encryptCiphertext(key, String(plain));
    },
    decrypt(payload) {
      if (!key || !payload) return null;
      return decryptCiphertext(key, payload);
    },
  };
}
