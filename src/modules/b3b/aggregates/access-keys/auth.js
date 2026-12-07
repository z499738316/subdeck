/*
 * 聚合公开鉴权：迁移标记 + 多密钥匹配 + 旧单密钥回退。
 *
 * 红线（R-04/R-05）：标记=1 只认密钥表；空集不再回退旧列；解密/DB 错误一律
 * 拒绝；全部停用不等于匿名；停用/删除/轮换在下一次请求立即失效。
 * 比较只用常量时间；返回值只含 id/名称/掩码等非敏感字段，命中值只交给本次
 * 请求的派生链接生成器，不写日志。
 */
import { timingSafeEqual } from 'node:crypto';

const MAX_CREDENTIAL_LENGTH = 512;

function safeEqualText(expected, actual) {
  const left = Buffer.from(String(expected ?? ''));
  const right = Buffer.from(String(actual ?? ''));
  if (left.length === 0 || left.length !== right.length) {
    // 长度不等也执行一次等长比较，避免明显的时间差分支。
    if (left.length > 0) timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

function usableCredential(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_CREDENTIAL_LENGTH;
}

/** 普通公开聚合的凭据顺序：?token= → X-Access-Token → X-Token；不 trim、不归一化。 */
function queryTokenOf(rawUrl) {
  try {
    return new URL(String(rawUrl || ''), 'http://localhost').searchParams.get('token') || '';
  } catch {
    return '';
  }
}

export function publicCredentialList(rawUrl, headers = {}) {
  return [queryTokenOf(rawUrl), headers['x-access-token'], headers['x-token']].filter(
    usableCredential,
  );
}

/** 旧口径只取第一个非空凭据（查询优先）；多密钥匹配时保持该语义不变。 */
export function publicPrimaryCredential(rawUrl, headers = {}) {
  return publicCredentialList(rawUrl, headers)[0] || '';
}

export function keyRowToIdentity(row) {
  return {
    id: Number(row.id),
    name: String(row.name || ''),
    mask: String(row.key_hint || ''),
    isLegacy: Boolean(row.is_legacy),
    quota: {
      enabled: Boolean(row.quota_enabled),
      rpm: row.quota_rpm === null ? null : Number(row.quota_rpm),
      tpm: row.quota_tpm === null ? null : Number(row.quota_tpm),
      concurrency: row.quota_concurrency === null ? null : Number(row.quota_concurrency),
    },
  };
}

function decryptOrNull(crypto, payload) {
  try {
    const value = crypto.decryptSecret(payload);
    return typeof value === 'string' && value ? value : null;
  } catch {
    return null;
  }
}

function legacyResolve(aggregate, credentials) {
  const token = String(aggregate?.accessToken || '');
  if (!token) {
    // 旧语义：普通聚合（含隐藏订阅）无密钥时匿名可读；AI/整包必须密钥。
    const anonymous = aggregate.kind !== 'ai' && aggregate.kind !== 'profile';
    return { allowed: anonymous, anonymous, key: null };
  }
  const allowed = credentials.some((credential) => safeEqualText(token, credential));
  return { allowed, anonymous: false, key: null };
}

export function createAccessKeyAuth({ repository, crypto }) {
  if (!repository || !crypto || typeof crypto.decryptSecret !== 'function') {
    throw new Error('访问密钥鉴权需要 repository 与 crypto.decryptSecret');
  }

  return {
    /**
     * @param {{ aggregate: object, credentials: string[] }} input
     * @returns {{ allowed: boolean, anonymous: boolean, key: null|object }}
     */
    resolve({ aggregate, credentials = [] } = {}) {
      if (!aggregate) return { allowed: false, anonymous: false, key: null };
      if (aggregate.hidden || !aggregate.accessKeysMigrated) {
        return legacyResolve(aggregate, credentials);
      }
      let rows;
      try {
        rows = repository.listRows(aggregate.id);
      } catch {
        return { allowed: false, anonymous: false, key: null };
      }
      if (!rows.length) {
        // 只有 AI 与整包原本强制密钥；其余类型零密钥保持匿名可读。
        const anonymous = aggregate.kind !== 'ai' && aggregate.kind !== 'profile';
        return { allowed: anonymous, anonymous, key: null };
      }
      const enabled = rows.filter((row) => Number(row.enabled) === 1);
      if (!enabled.length) return { allowed: false, anonymous: false, key: null };
      const decoded = [];
      for (const row of enabled) {
        const value = decryptOrNull(crypto, row.key_cipher);
        if (value) decoded.push({ row, value });
      }
      if (!decoded.length) return { allowed: false, anonymous: false, key: null };
      for (const credential of credentials) {
        if (!usableCredential(credential)) continue;
        for (const entry of decoded) {
          if (safeEqualText(entry.value, credential)) {
            return {
              allowed: true,
              anonymous: false,
              key: { ...keyRowToIdentity(entry.row), value: credential },
            };
          }
        }
      }
      return { allowed: false, anonymous: false, key: null };
    },
  };
}
