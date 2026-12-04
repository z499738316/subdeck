/*
 * B3b 平台加密适配：只读加载与当前 3.0 库配对的 secret.key，缺失时不生成；
 * 密文格式与 2.10.2 一致（AES-256-GCM v1）。不 import 旧 src/infra/crypto.js。
 */
import { HttpError } from '../../infra/errors.js';
import {
  decryptCiphertext,
  encryptCiphertext,
  inspectSecretKeyFile,
} from '../../platform/crypto.js';

function loadKey(keyPath) {
  if (!keyPath) return null;
  const state = inspectSecretKeyFile(keyPath);
  return state.present && state.valid ? state.key : null;
}

export function createB3bCrypto(keyPath = '') {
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
  };
}
