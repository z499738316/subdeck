import type { PlatformDatabase } from '../../../types/db.js';
import { HttpError } from '../../../infra/errors.js';
import {
  HOST_TOKEN_PATTERN,
  extractBearerHostToken,
  generateHostToken,
  hashHostToken,
  hostTokenHint,
  maskHostToken,
  safeEqualText,
} from '../../../shared/host-token.js';
import type { B4Crypto } from '../common/crypto.js';
import type { HostRow, HostTokenParts } from './store.js';

/*
 * 3.0-B4 主机上报凭据服务：注入 3.0 连接与平台 crypto，不 import 旧
 * `src/db.js`/`infra/crypto.js`。格式/掩码/哈希规则来自 `shared/host-token.js`。
 *
 * - 加密前确认 key 可用且既有密文能解密；3.0 不生成新 key，缺 key 一律 503；
 * - 查找按 token_hash 单条定位，再解密后常量时间复核，避免可测时序；
 * - report 侧把 503 映射为旧外部固定文案（HOST_SECRET_MESSAGE）。
 */

export const HOST_SECRET_MESSAGE =
  '本地密钥 secret.key 缺失或不可用，无法解密主机凭据；请恢复 secret.key 备份后重试';

export {
  HOST_TOKEN_PATTERN,
  extractBearerHostToken,
  generateHostToken,
  hashHostToken,
  hostTokenHint,
  maskHostToken,
};

export interface HostTokenService {
  assertSecretKey(): void;
  protect(token: string): HostTokenParts;
  reveal(row: HostRow): string;
  findByToken(token: string): HostRow | null;
  validateTokenFormat(token: unknown): boolean;
}

interface HostTokenServiceDeps {
  db: PlatformDatabase;
  crypto: B4Crypto;
}

function secretUnavailable(): HttpError {
  return new HttpError(503, HOST_SECRET_MESSAGE, { code: 'unavailable' });
}

export function createHostTokenService({ db, crypto }: HostTokenServiceDeps): HostTokenService {
  if (!db) throw new Error('createHostTokenService 需要 db');
  if (!crypto) throw new Error('createHostTokenService 需要 crypto');

  function assertSecretKey(): void {
    const sample = (
      db.prepare("SELECT token_cipher FROM hosts WHERE token_cipher <> '' LIMIT 1").get() as
        { token_cipher: string } | undefined
    )?.token_cipher;
    if (!crypto.keyPresent) throw secretUnavailable();
    if (sample && crypto.decrypt(sample) === null) throw secretUnavailable();
  }

  function protect(token: string): HostTokenParts {
    assertSecretKey();
    return {
      cipher: crypto.encrypt(token),
      hash: hashHostToken(token),
      hint: hostTokenHint(token),
    };
  }

  function reveal(row: HostRow): string {
    assertSecretKey();
    const plain = crypto.decrypt(row?.token_cipher);
    if (typeof plain !== 'string' || !plain) throw secretUnavailable();
    return plain;
  }

  function findByToken(token: string): HostRow | null {
    const row = db.prepare('SELECT * FROM hosts WHERE token_hash = ?').get(hashHostToken(token)) as
      HostRow | undefined;
    if (!row) return null;
    const plain = reveal(row);
    return safeEqualText(plain, token) ? row : null;
  }

  function validateTokenFormat(token: unknown): boolean {
    return typeof token === 'string' && HOST_TOKEN_PATTERN.test(token);
  }

  return { assertSecretKey, protect, reveal, findByToken, validateTokenFormat };
}
