/*
 * 聚合公开鉴权：迁移标记 + 多密钥匹配（唯一鉴权源为 aggregate_access_keys）。
 *
 * 红线（R-04/R-05）：未迁移（包含迁移失败/缺 key）一律 fail-closed 拒绝，
 * 绝不再读旧 access_token；空集不再回退旧列；解密/DB 错误一律拒绝；
 * 全部停用不等于匿名；停用/删除/轮换在下一次请求立即失效。
 * 比较只用常量时间；返回值只含 id/名称/掩码等非敏感字段，命中值只交给本次
 * 请求的派生链接生成器，不写日志。
 */
import { timingSafeEqual } from 'node:crypto';
import type { AccessKeyRow } from './model.js';
import type { AiBudgetValue } from '../../../../types/ai.js';
import { parseKeyBudget } from './budget.js';

const MAX_CREDENTIAL_LENGTH = 512;

interface AuthRepository {
  listRows(aggregateId: unknown): AccessKeyRow[];
}

interface AuthCrypto {
  decryptSecret(payload: string): string | null;
}

interface AuthAggregate {
  id?: unknown;
  kind?: unknown;
  hidden?: unknown;
  accessKeysMigrated?: unknown;
  accessToken?: unknown;
}

interface KeyIdentity {
  id: number;
  name: string;
  mask: string;
  isLegacy: boolean;
  quota: {
    enabled: boolean;
    rpm: number | null;
    tpm: number | null;
    concurrency: number | null;
  };
  budget: AiBudgetValue | null;
}

export interface AuthResolution {
  allowed: boolean;
  anonymous: boolean;
  key: Record<string, unknown> | null;
}

function safeEqualText(expected: unknown, actual: unknown): boolean {
  const left = Buffer.from(String(expected ?? ''));
  const right = Buffer.from(String(actual ?? ''));
  if (left.length === 0 || left.length !== right.length) {
    // 长度不等也执行一次等长比较，避免明显的时间差分支。
    if (left.length > 0) timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

function usableCredential(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_CREDENTIAL_LENGTH;
}

/** 普通公开聚合的凭据顺序：?token= → X-Access-Token → X-Token；不 trim、不归一化。 */
function queryTokenOf(rawUrl: unknown): string {
  try {
    return new URL(String(rawUrl || ''), 'http://localhost').searchParams.get('token') || '';
  } catch {
    return '';
  }
}

export function publicCredentialList(
  rawUrl: unknown,
  headers: Record<string, unknown> = {},
): string[] {
  return [queryTokenOf(rawUrl), headers['x-access-token'], headers['x-token']].filter(
    usableCredential,
  );
}

/** 旧口径只取第一个非空凭据（查询优先）；多密钥匹配时保持该语义不变。 */
export function publicPrimaryCredential(
  rawUrl: unknown,
  headers: Record<string, unknown> = {},
): string {
  return publicCredentialList(rawUrl, headers)[0] || '';
}

export function keyRowToIdentity(row: AccessKeyRow): KeyIdentity {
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
    budget: parseKeyBudget(row.budget_json),
  };
}

function decryptOrNull(crypto: AuthCrypto, payload: string): string | null {
  try {
    const value = crypto.decryptSecret(payload);
    return typeof value === 'string' && value ? value : null;
  } catch {
    return null;
  }
}

export function createAccessKeyAuth({
  repository,
  crypto,
}: {
  repository: AuthRepository;
  crypto: AuthCrypto;
}) {
  if (!repository || !crypto || typeof crypto.decryptSecret !== 'function') {
    throw new Error('访问密钥鉴权需要 repository 与 crypto.decryptSecret');
  }

  return {
    resolve({
      aggregate,
      credentials = [],
    }: { aggregate?: AuthAggregate | null; credentials?: string[] } = {}): AuthResolution {
      if (!aggregate) return { allowed: false, anonymous: false, key: null };
      if (!aggregate.accessKeysMigrated) {
        // 未迁移/迁移失败/缺 key：零密钥 fail-closed（公开端点统一 404）。
        return { allowed: false, anonymous: false, key: null };
      }
      let rows: AccessKeyRow[];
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
      const decoded: Array<{ row: AccessKeyRow; value: string }> = [];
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
