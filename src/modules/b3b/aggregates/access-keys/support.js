/* 访问密钥服务共享小工具：错误、加解密、默认镜像、链接与审计字段。 */
import { HttpError } from '../../../../infra/errors.js';
import { buildAggregateLink } from '../links.js';
import { LEGACY_KEY_NAME, maskSecret } from './model.js';

export function conflictError(field, message) {
  return new HttpError(409, '资源冲突', {
    code: 'conflict',
    fieldErrors: [{ path: field, message }],
  });
}

export function keyNotFound() {
  return new HttpError(404, '密钥不存在', { code: 'not_found' });
}

export function secretKeyMissing() {
  return new HttpError(503, '服务器缺少 secret.key，无法保存访问密钥', {
    code: 'secret_key_missing',
  });
}

export function encryptValue(ctx, value) {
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

export function digestOf(ctx, value) {
  if (!ctx.crypto.keyPresent) throw secretKeyMissing();
  try {
    return ctx.crypto.digestSecret(value);
  } catch {
    throw secretKeyMissing();
  }
}

export function refreshMirror(ctx, aggregateId) {
  const row = ctx.repository.firstEnabledRow(aggregateId);
  let value = null;
  if (row) {
    try {
      value = ctx.crypto.decryptSecret(row.key_cipher);
    } catch {
      value = null;
    }
  }
  ctx.repository.setLegacyMirror(aggregateId, value);
}

/**
 * 清理网关配额层中该密钥的窗口/并发状态（内存）。
 * 未接线（纯 b3b 装配）或清理异常不阻塞管理操作。
 */
export function forgetQuota(ctx, keyId) {
  try {
    ctx.quotaState?.forget?.(Number(keyId));
  } catch {
    /* 内存状态清理失败不影响密钥操作 */
  }
}

export function requireAggregate(ctx, aggregateId) {
  const row = ctx.repository.findAggregateRow(aggregateId);
  if (!row || Number(row.hidden) === 1) {
    throw new HttpError(404, '聚合配置不存在', { code: 'not_found' });
  }
  return row;
}

export function aggregateForLink(ctx, aggregateId) {
  const row = ctx.repository.findLinkRow(aggregateId);
  if (!row) throw new HttpError(404, '聚合配置不存在', { code: 'not_found' });
  return row;
}

function parseConfig(text) {
  try {
    const parsed = JSON.parse(text || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** 用本次密钥生成完整链接；密钥值只存在于返回值，不写日志。 */
export function keyUrl(ctx, aggregateId, value, baseUrl) {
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
    input: {},
  }).url;
}

export function auditKey(row, aggregate, fields, extra = null) {
  return {
    keyId: Number(row.id),
    keyName: String(row.name || ''),
    aggregateKind: aggregate.kind,
    fields,
    ...(extra && typeof extra === 'object' ? { quota: extra } : {}),
  };
}

/** 预置的默认密钥行（迁移/旧字段同步共用）。 */
export function legacyRowValues(aggregateId, encrypted, now) {
  return {
    aggregateId,
    name: LEGACY_KEY_NAME,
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
