/*
 * B3b 平台加密适配：只读加载与当前 3.0 库配对的 secret.key，缺失时不生成；
 * 密文格式与 2.10.2 一致（AES-256-GCM v1）。不 import 旧 src/infra/crypto.js。
 */
import crypto from 'node:crypto';
import { HttpError } from '../../infra/errors.js';
import {
  decryptCiphertext,
  encryptCiphertext,
  inspectSecretKeyFile,
} from '../../platform/crypto.js';

function loadKey(keyPath: string): Buffer | null {
  if (!keyPath) return null;
  const state = inspectSecretKeyFile(keyPath);
  return state.present && state.valid ? state.key : null;
}

export interface B3bCrypto {
  keyPresent: boolean;
  encryptSecret(plain: unknown): string;
  decryptSecret(payload: string): string | null;
  digestSecret(plain: unknown): string;
}

export function createB3bCrypto(keyPath = ''): B3bCrypto {
  const key = loadKey(keyPath);
  return {
    keyPresent: Boolean(key),
    encryptSecret(plain) {
      if (!key) throw new HttpError(500, '服务器内部错误', { code: 'internal_error' });
      return encryptCiphertext(key, String(plain));
    },
    /** 解密失败返回 null（调用方按固定安全文案处理）。 */
    decryptSecret(payload) {
      if (!key || !payload) return null;
      return decryptCiphertext(key, payload);
    },
    /**
     * 密钥值摘要：HMAC-SHA256（secret.key 作 key），只用于同聚合值唯一性与
     * 快速匹配，不落明文；DB 泄露时没有 secret.key 也无法离线校验猜测。
     */
    digestSecret(plain) {
      if (!key) throw new HttpError(500, '服务器内部错误', { code: 'internal_error' });
      return crypto.createHmac('sha256', key).update(String(plain)).digest('hex');
    },
  };
}
