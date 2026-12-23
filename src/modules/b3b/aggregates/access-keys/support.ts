/* 访问密钥服务共享小工具：错误、加解密、默认镜像、链接与审计字段。 */
import { HttpError } from '../../../../infra/errors.js';
import { buildAggregateLink } from '../links.js';
import type { LinkOptionsInput } from '../links.js';
import { DEFAULT_KEY_NAME, maskSecret } from './model.js';
import type { AccessKeyRow, QuotaValue } from './model.js';
import type {
  AccessKeyRepository,
  AggregateKeyRow,
  AggregateLinkRow,
  KeyInsertRow,
} from './repository.js';
import type { B3bCrypto } from '../../crypto.js';
import type { AiBudgetValue } from '../../../../types/ai.js';

export interface AccessKeyQuotaState {
  forget?(keyId: number): unknown;
}

export interface AccessKeyLogger {
  warn(message: string, meta?: Record<string, unknown>): void;
}

export interface AccessKeyContext {
  repository: AccessKeyRepository;
  crypto: B3bCrypto;
  clock: () => number;
  quotaState: AccessKeyQuotaState | null;
  logger: AccessKeyLogger;
}

export interface EncryptedValue {
  keyCipher: string;
  keyDigest: string;
  keyHint: string;
}

export function conflictError(field: string, message: string): HttpError {
  return new HttpError(409, '资源冲突', {
    code: 'conflict',
    fieldErrors: [{ path: field, message }],
  });
}

export function keyNotFound(): HttpError {
  return new HttpError(404, '密钥不存在', { code: 'not_found' });
}

export function secretKeyMissing(): HttpError {
  return new HttpError(503, '服务器缺少 secret.key，无法保存访问密钥', {
    code: 'secret_key_missing',
  });
}

export function encryptValue(ctx: AccessKeyContext, value: unknown): EncryptedValue {
  if (!ctx.crypto.keyPresent) throw secretKeyMissing();
  try {
    return {
      keyCipher: ctx.crypto.encryptSecret(value),
      keyDigest: ctx.crypto.digestSecret(value),
      keyHint: maskSecret(value),
    };
  } catch {
    throw secretKeyMissing();
  }
}

export function digestOf(ctx: AccessKeyContext, value: unknown): string {
  if (!ctx.crypto.keyPresent) throw secretKeyMissing();
  try {
    return ctx.crypto.digestSecret(value);
  } catch {
    throw secretKeyMissing();
  }
}

/**
 * 清理网关配额层中该密钥的窗口/并发状态（内存）。
 * 未接线（纯 b3b 装配）或清理异常不阻塞管理操作。
 */
export function forgetQuota(ctx: AccessKeyContext, keyId: unknown): void {
  try {
    ctx.quotaState?.forget?.(Number(keyId));
  } catch {
    /* 内存状态清理失败不影响密钥操作 */
  }
}

export function requireAggregate(ctx: AccessKeyContext, aggregateId: unknown): AggregateKeyRow {
  const row = ctx.repository.findAggregateRow(aggregateId);
  if (!row || Number(row.hidden) === 1) {
    throw new HttpError(404, '聚合配置不存在', { code: 'not_found' });
  }
  return row;
}

export function aggregateForLink(ctx: AccessKeyContext, aggregateId: unknown): AggregateLinkRow {
  const row = ctx.repository.findLinkRow(aggregateId);
  if (!row) throw new HttpError(404, '聚合配置不存在', { code: 'not_found' });
  return row;
}

function parseConfig(text: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** 用本次密钥生成完整链接；密钥值只存在于返回值，不写日志。 */
export function keyUrl(
  ctx: AccessKeyContext,
  aggregateId: unknown,
  value: unknown,
  baseUrl: unknown,
  input: LinkOptionsInput = {},
): string {
  const aggregate = aggregateForLink(ctx, aggregateId);
  return buildAggregateLink({
    baseUrl: String(baseUrl || ''),
    aggregate: {
      id: aggregate.id,
      slug: aggregate.slug,
      name: aggregate.name,
      kind: aggregate.kind,
      config: parseConfig(aggregate.config),
      accessToken: value,
    },
    input,
  }).url;
}

export interface KeyAuditExtras {
  quota?: QuotaValue | null;
  /** 仅当限额实际变化时传入；null 表示清除（必须显式区分“未记录”）。 */
  budget?: AiBudgetValue | null;
}

export function auditKey(
  row: AccessKeyRow,
  aggregate: { kind?: unknown },
  fields: string[],
  extras: KeyAuditExtras = {},
): Record<string, unknown> {
  return {
    keyId: Number(row.id),
    keyName: String(row.name || ''),
    aggregateKind: aggregate.kind,
    fields,
    ...(extras.quota && typeof extras.quota === 'object' ? { quota: extras.quota } : {}),
    ...(Object.prototype.hasOwnProperty.call(extras, 'budget') ? { budget: extras.budget } : {}),
  };
}

/** 预置的默认密钥行（迁移/旧字段同步共用）。 */
export function legacyRowValues(
  aggregateId: number,
  encrypted: EncryptedValue,
  now: string,
): KeyInsertRow {
  return {
    aggregateId,
    name: DEFAULT_KEY_NAME,
    remark: '',
    ...encrypted,
    enabled: true,
    isLegacy: true,
    quotaEnabled: false,
    quotaRpm: null,
    quotaTpm: null,
    quotaConcurrency: null,
    createdAt: now,
    updatedAt: now,
  };
}

/** 新建聚合的首枚默认密钥行：不是旧 access_token 迁移而来，不标旧密钥。 */
export function initialKeyRowValues(
  aggregateId: number,
  encrypted: EncryptedValue,
  now: string,
): KeyInsertRow {
  return { ...legacyRowValues(aggregateId, encrypted, now), isLegacy: false };
}
