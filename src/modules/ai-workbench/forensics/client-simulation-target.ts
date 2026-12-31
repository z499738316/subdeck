/*
 * 虚拟客户端模拟目标解析（Phase 4 批 2，R-10 / R-02）：
 * - 请求路径只由服务端按入参编号从库内解析；只读安全列（不读 access_token / hidden 无关列）；
 * - 拼路径前断言对象 kind 与 slug 字符域，不符即不发请求；
 * - 凭据只经组合根注入的窄端口取得（b3b 域内解密），值只存在于单次执行器局部作用域。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import type {
  AggregateCredentialPort,
  AggregateCredentialResult,
} from './client-simulation-types.js';

export interface AggregateTargetRow {
  id: number;
  slug: string;
  name: string;
  kind: string;
  enabled: number;
  expires_at: string | null;
}

export type AggregateTargetResolution =
  | { status: 'ok'; target: AggregateTargetRow }
  | { status: 'not_found'; id: number }
  | { status: 'kind_mismatch'; id: number; name: string }
  | { status: 'disabled'; target: AggregateTargetRow }
  | { status: 'expired'; target: AggregateTargetRow }
  | { status: 'invalid'; id: number; name: string };

const PROFILE_SLUG = /^[A-Za-z0-9_-]+$/;
const SOURCE_SLUG = /^[A-Za-z0-9._-]+$/;

export function slugValidForKind(kind: string, slug: unknown): boolean {
  if (typeof slug !== 'string' || slug.length === 0) return false;
  if (kind === 'profile') return PROFILE_SLUG.test(slug);
  return SOURCE_SLUG.test(slug);
}

export function findAggregateTargetRow(
  db: PlatformDatabase,
  aggregateId: number,
): AggregateTargetRow | null {
  const row = db
    .prepare('SELECT id, slug, name, kind, enabled, expires_at FROM aggregates WHERE id = ?')
    .get(aggregateId) as AggregateTargetRow | undefined;
  return row ?? null;
}

export function resolveAggregateTarget(
  db: PlatformDatabase,
  aggregateId: number,
  expectedKind: string,
  now: number,
): AggregateTargetResolution {
  const row = findAggregateTargetRow(db, aggregateId);
  if (!row) return { status: 'not_found', id: aggregateId };
  const target: AggregateTargetRow = {
    id: Number(row.id),
    slug: String(row.slug ?? ''),
    name: String(row.name ?? ''),
    kind: String(row.kind ?? ''),
    enabled: Number(row.enabled),
    expires_at: row.expires_at ?? null,
  };
  if (target.kind !== expectedKind) {
    return { status: 'kind_mismatch', id: target.id, name: target.name };
  }
  if (!slugValidForKind(expectedKind, target.slug)) {
    return { status: 'invalid', id: target.id, name: target.name };
  }
  if (target.enabled !== 1) return { status: 'disabled', target };
  if (isAggregateExpired(target.expires_at, now)) return { status: 'expired', target };
  return { status: 'ok', target };
}

function validSecretValue(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 512) return false;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return false;
  }
  return true;
}

/** 经凭据窄端口取本聚合「启用且编号最大」的访问密钥；任何异常按不可用收口。 */
export function selectAggregateCredential(
  port: AggregateCredentialPort | null,
  aggregateId: number,
): AggregateCredentialResult {
  if (typeof port !== 'function') return { kind: 'unavailable' };
  let result: AggregateCredentialResult;
  try {
    result = port(aggregateId);
  } catch {
    return { kind: 'unavailable' };
  }
  if (!result || typeof result !== 'object') return { kind: 'unavailable' };
  if (result.kind === 'no_keys') return { kind: 'no_keys' };
  if (result.kind === 'secret' && validSecretValue(result.value)) {
    return { kind: 'secret', value: result.value };
  }
  return { kind: 'unavailable' };
}
