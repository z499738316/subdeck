/*
 * B5b 配置加解密适配：只消费注入的 3.0 crypto 端口（平台 AES-256-GCM），
 * secret.key 缺失/不匹配时 fail-closed（固定 503），不生成新 key、不写半套数据。
 */
import { HttpError } from '../../../infra/errors.js';

/** 注入端口的字符串转换函数（缺 key 时平台实现自身 fail-closed）。 */
export type CryptoTransform = (value: string) => string;

/** 组合根注入的 crypto 端口视图：只探测 keyPresent 与两个转换函数。 */
export interface McpCryptoPort {
  keyPresent?: unknown;
  encryptSecret?: CryptoTransform;
  decryptSecret?: CryptoTransform;
}

function unavailable() {
  return new HttpError(503, '服务不可用', { code: 'unavailable' });
}

export function createMcpCrypto(port: McpCryptoPort) {
  if (
    !port ||
    (typeof port.encryptSecret !== 'function' && typeof port.decryptSecret !== 'function')
  ) {
    throw new Error('createMcpCrypto 需要注入 crypto 端口');
  }
  const keyPresent = port.keyPresent !== false && typeof port.encryptSecret === 'function';
  return {
    keyPresent,
    encryptSecret(plain: unknown): string {
      // 直接经端口对象调用（base 语义）：保留 this 绑定，不改变自定义端口的运行期行为。
      if (!keyPresent || typeof port.encryptSecret !== 'function') throw unavailable();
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
    decryptSecret(payload: unknown): string | null {
      if (!payload || typeof port.decryptSecret !== 'function') return null;
      try {
        return port.decryptSecret(String(payload));
      } catch {
        return null;
      }
    },
  };
}

/** crypto 服务类型（由工厂推断；跨文件 `import type` 使用）。 */
export type McpCryptoService = ReturnType<typeof createMcpCrypto>;
