/*
 * B5b 配置加解密适配：只消费注入的 3.0 crypto 端口（平台 AES-256-GCM），
 * secret.key 缺失/不匹配时 fail-closed（固定 503），不生成新 key、不写半套数据。
 */
import { HttpError } from '../../../infra/errors.js';

function unavailable() {
  return new HttpError(503, '服务不可用', { code: 'unavailable' });
}

/**
 * @param {{keyPresent?: boolean, encryptSecret: Function, decryptSecret: Function}} port
 */
export function createMcpCrypto(port) {
  if (
    !port ||
    (typeof port.encryptSecret !== 'function' && typeof port.decryptSecret !== 'function')
  ) {
    throw new Error('createMcpCrypto 需要注入 crypto 端口');
  }
  const keyPresent = port.keyPresent !== false && typeof port.encryptSecret === 'function';
  return {
    keyPresent,
    encryptSecret(plain) {
      if (!keyPresent) throw unavailable();
      try {
        const value = port.encryptSecret(String(plain));
        if (!value) throw unavailable();
        return value;
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw unavailable();
      }
    },
    /** 解密失败返回 null；调用方必须按 fail-closed 处理，不得回退空配置外呼。 */
    decryptSecret(payload) {
      if (!payload || typeof port.decryptSecret !== 'function') return null;
      try {
        return port.decryptSecret(String(payload));
      } catch {
        return null;
      }
    },
  };
}
