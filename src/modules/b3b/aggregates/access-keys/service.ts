/*
 * 聚合访问密钥管理服务：列表/创建/编辑/启停/轮换/删除/复制链接与统计。
 * 迁移回填在 migrate.js；加密/掩码/链接等小工具在 support.js。
 *
 * 安全口径：新值只以 AES-256-GCM 密文落库；列表只回显掩码；完整值只出现在
 * 创建/轮换响应与显式复制链接的 URL；审计只给 id/名称与变更字段。
 */
import { HttpError } from '../../../../infra/errors.js';
import { moduleLogger } from '../../../../infra/logger.js';
import { isAggregateExpired } from '../../../../shared/aggregate-expiry.js';
import { generateAccessToken } from '../../../../shared/token-format.js';
import {
  ACCESS_KEY_MAX,
  fieldError,
  keyView,
  normalizeQuota,
  validateName,
  validateRemark,
  validateValue,
} from './model.js';
import type { AccessKeyRow, QuotaInput, QuotaValue } from './model.js';
import {
  auditKey,
  conflictError,
  encryptValue,
  forgetQuota,
  keyNotFound,
  keyUrl,
  requireAggregate,
  secretKeyMissing,
} from './support.js';
import type {
  AccessKeyContext,
  AccessKeyQuotaState,
  EncryptedValue,
  KeyAuditExtras,
} from './support.js';
import type { KeyBudgetInput } from './budget.js';
import { keyBudgetText, parseKeyBudget, sameKeyBudget, validateKeyBudget } from './budget.js';
import {
  assertLegacyTokenUsable,
  bootstrapAggregate,
  createInitialKey,
  ensureMigrated,
  migrateAll,
  syncLegacyToken,
} from './migrate.js';
import type { AccessKeyRepository, AggregateKeyRow } from './repository.js';
import type { B3bCrypto } from '../../crypto.js';
import type { LinkOptionsInput } from '../links.js';

const LOG_MODULE = 'aggregate-access-keys';

export interface KeyInput {
  name?: unknown;
  remark?: unknown;
  value?: unknown;
  quota?: QuotaInput | null;
  budget?: unknown;
}

interface KeyMutationOptions {
  baseUrl?: unknown;
  /** 订阅聚合链接选项（format/格式开关）；缺省按默认 mihomo。 */
  input?: LinkOptionsInput;
}

export interface AccessKeyServiceDeps {
  repository?: AccessKeyRepository;
  crypto?: B3bCrypto;
  clock?: () => number;
  quotaState?: AccessKeyQuotaState | null;
}

interface KeyListResult {
  items: ReturnType<typeof keyView>[];
  meta: { max: number; keyCount: number; enabledKeyCount: number };
}

interface KeyCreateResult {
  key: ReturnType<typeof keyView>;
  secret: string;
  url: string;
  audit: Record<string, unknown>;
}

interface KeyUpdateResult {
  key: ReturnType<typeof keyView>;
  audit: Record<string, unknown>;
}

interface KeyRotateResult {
  key: ReturnType<typeof keyView>;
  secret: string;
  url: string;
  audit: Record<string, unknown>;
}

interface KeyLinkResult {
  url: string;
  audit: Record<string, unknown>;
}

/** 虚拟客户端模拟用的单把可用密钥（Phase 4 批 2；只在 b3b 域内解密，值不落日志/缓存）。 */
export type AggregateCredentialSecret =
  { kind: 'secret'; value: string } | { kind: 'no_keys' } | { kind: 'unavailable' };

export interface AccessKeyService {
  list(aggregateId: unknown): KeyListResult;
  create(aggregateId: unknown, input: KeyInput, options?: KeyMutationOptions): KeyCreateResult;
  update(aggregateId: unknown, keyId: unknown, input: KeyInput): KeyUpdateResult;
  setEnabled(aggregateId: unknown, keyId: unknown, enabled: unknown): KeyUpdateResult;
  rotate(
    aggregateId: unknown,
    keyId: unknown,
    input: KeyInput,
    options?: KeyMutationOptions,
  ): KeyRotateResult;
  remove(
    aggregateId: unknown,
    keyId: unknown,
  ): { deleted: boolean; audit: Record<string, unknown> };
  link(aggregateId: unknown, keyId: unknown, options?: KeyMutationOptions): KeyLinkResult;
  keyAvailable(): boolean;
  assertLegacyTokenUsable(aggregateId: unknown, token: unknown): void;
  migrateAll(): { migrated: number; failed: number };
  ensureMigrated(aggregateId: unknown): AggregateKeyRow | null;
  bootstrapAggregate(aggregateId: unknown): AggregateKeyRow | null;
  createInitialKey(aggregateId: unknown, token: unknown): void;
  syncLegacyToken(aggregateId: unknown, token: unknown): void;
  defaultSecret(aggregateId: unknown): string;
  /** 启用密钥中编号最大者解密（失败不合试下一枚、不降级匿名；只用于模拟器单次请求）。 */
  latestEnabledSecret(aggregateId: unknown): AggregateCredentialSecret;
  countsForAggregates(): Map<number, { keyCount: number; enabledKeyCount: number }>;
  recordUsage(keyId: unknown): void;
}

function listKeys(ctx: AccessKeyContext, aggregateId: unknown): KeyListResult {
  const aggregate = requireAggregate(ctx, aggregateId);
  ensureMigrated(ctx, aggregate.id);
  const rows = ctx.repository.listRows(aggregate.id);
  return {
    items: rows.map((row) => keyView(row, aggregate.kind)),
    meta: {
      max: ACCESS_KEY_MAX,
      keyCount: rows.length,
      enabledKeyCount: rows.filter((row) => Number(row.enabled) === 1).length,
    },
  };
}

function limitReached(): void {
  fieldError('body.name', `密钥上限 ${ACCESS_KEY_MAX} 枚，请先删除不用的密钥`);
}

interface NewKeyFields {
  name: string;
  remark: string;
  encrypted: EncryptedValue;
  quota: QuotaValue;
  budgetJson: string | null;
}

function insertNewKeyRow(ctx: AccessKeyContext, aggregateId: number, fields: NewKeyFields): number {
  try {
    return ctx.repository.transaction(() => {
      if (ctx.repository.countRows(aggregateId) >= ACCESS_KEY_MAX) limitReached();
      const now = new Date(ctx.clock()).toISOString();
      return ctx.repository.insertRow({
        aggregateId,
        name: fields.name,
        remark: fields.remark,
        ...fields.encrypted,
        enabled: true,
        isLegacy: false,
        quotaEnabled: fields.quota.enabled,
        quotaRpm: fields.quota.rpm,
        quotaTpm: fields.quota.tpm,
        quotaConcurrency: fields.quota.concurrency,
        budgetJson: fields.budgetJson,
        createdAt: now,
        updatedAt: now,
      });
    });
  } catch (err) {
    const error = err as { code?: unknown } | null | undefined;
    if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE')
      throw conflictError('body.name', '同名密钥已存在');
    throw err;
  }
}

function createdAudit(
  row: AccessKeyRow,
  aggregate: { kind?: unknown },
  quota: QuotaValue,
  budget: KeyBudgetInput,
  hasBudget: boolean,
): Record<string, unknown> {
  const fields = ['name', 'remark'];
  if (hasBudget) fields.push('budget');
  return auditKey(row, aggregate, fields, {
    ...(quota.enabled ? { quota } : {}),
    ...(hasBudget ? { budget: budget.value } : {}),
  });
}

function createKey(
  ctx: AccessKeyContext,
  aggregateId: unknown,
  input: KeyInput,
  { baseUrl = '' }: KeyMutationOptions = {},
): KeyCreateResult {
  const aggregate = requireAggregate(ctx, aggregateId);
  ensureMigrated(ctx, aggregate.id);
  const budget = validateKeyBudget(input.budget, { aggregateKind: aggregate.kind });
  const name = validateName(input.name);
  const remark = validateRemark(input.remark);
  const custom = validateValue(input.value);
  const quota = normalizeQuota(input.quota, { aggregateKind: aggregate.kind });
  if (ctx.repository.countRows(aggregate.id) >= ACCESS_KEY_MAX) limitReached();
  if (ctx.repository.findByName(aggregate.id, name))
    throw conflictError('body.name', '同名密钥已存在');
  const value = custom || generateAccessToken();
  if (value.length > 128) fieldError('body.value', '密钥需为 16–128 个可打印字符');
  const encrypted = encryptValue(ctx, value);
  if (ctx.repository.findByDigest(aggregate.id, encrypted.keyDigest)) {
    throw conflictError('body.value', '密钥已存在');
  }
  // 链接生成可能因 file 聚合配置损坏抛 409；在事务前完成，失败不落库、不占名额。
  const url = keyUrl(ctx, aggregate.id, value, baseUrl);
  const budgetJson = budget.provided ? keyBudgetText(budget.value) : null;
  const id = insertNewKeyRow(ctx, aggregate.id, { name, remark, encrypted, quota, budgetJson });
  const row = ctx.repository.findRow(aggregate.id, id);
  if (!row) throw new TypeError('密钥写入后回读失败');
  if (budget.provided) ctx.repository.syncKeyBudgetState(row.id, budget.value, ctx.clock());
  return {
    key: keyView(row, aggregate.kind),
    secret: value,
    url,
    audit: createdAudit(row, aggregate, quota, budget, budgetJson !== null),
  };
}

function currentQuota(row: AccessKeyRow): QuotaValue {
  return {
    enabled: Boolean(row.quota_enabled),
    rpm: row.quota_rpm,
    tpm: row.quota_tpm,
    concurrency: row.quota_concurrency,
  };
}

function quotaChanged(row: AccessKeyRow, quota: QuotaValue): boolean {
  return (
    Boolean(row.quota_enabled) !== Boolean(quota.enabled) ||
    Number(row.quota_rpm) !== Number(quota.rpm) ||
    Number(row.quota_tpm) !== Number(quota.tpm) ||
    Number(row.quota_concurrency) !== Number(quota.concurrency)
  );
}

function updateAuditExtras(
  fields: string[],
  quota: QuotaValue,
  budget: KeyBudgetInput,
  budgetChanged: boolean,
): KeyAuditExtras {
  return {
    ...(fields.includes('quota') ? { quota } : {}),
    ...(budgetChanged ? { budget: budget.value } : {}),
  };
}

function updateKey(
  ctx: AccessKeyContext,
  aggregateId: unknown,
  keyId: unknown,
  input: KeyInput,
): KeyUpdateResult {
  const aggregate = requireAggregate(ctx, aggregateId);
  const row = ctx.repository.findRow(aggregate.id, keyId);
  if (!row) throw keyNotFound();
  const budget = validateKeyBudget(input.budget, { aggregateKind: aggregate.kind });
  const name = input.name === undefined ? row.name : validateName(input.name);
  const remark = input.remark === undefined ? row.remark : validateRemark(input.remark);
  const quota =
    input.quota === undefined
      ? currentQuota(row)
      : normalizeQuota(input.quota, { aggregateKind: aggregate.kind });
  if (ctx.repository.findByName(aggregate.id, name, { excludeId: row.id })) {
    throw conflictError('body.name', '同名密钥已存在');
  }
  const fields: string[] = [];
  if (name !== row.name) fields.push('name');
  if (remark !== row.remark) fields.push('remark');
  const quotaToggled =
    input.quota !== undefined && Boolean(row.quota_enabled) !== Boolean(quota.enabled);
  if (input.quota !== undefined && quotaChanged(row, quota)) fields.push('quota');
  const budgetChanged =
    budget.provided && !sameKeyBudget(parseKeyBudget(row.budget_json), budget.value);
  if (budgetChanged) fields.push('budget');
  ctx.repository.transaction(() => {
    ctx.repository.updateDetails(row.id, {
      name,
      remark,
      quota,
      budgetJson: budget.provided ? keyBudgetText(budget.value) : undefined,
      updatedAt: new Date(ctx.clock()).toISOString(),
    });
    // 密钥限额启用/停用/清空在管理端显式维护启用标记与当前周期计数，
    // 不依赖停用态期间是否恰好有网关请求经过。
    if (budget.provided) {
      ctx.repository.syncKeyBudgetState(row.id, budget.value, ctx.clock());
    }
  });
  // 关闭配额立即丢弃该密钥的窗口/并发计数；重新开启从开启时刻从零开始。
  if (quotaToggled) forgetQuota(ctx, row.id);
  const updated = ctx.repository.findRow(aggregate.id, row.id);
  // 更新后回读；缺行属数据库异常（base 在 keyView 读空行抛 TypeError，500）。
  if (!updated) throw new TypeError('密钥回读失败');
  return {
    key: keyView(updated, aggregate.kind),
    audit: auditKey(
      updated,
      aggregate,
      fields,
      updateAuditExtras(fields, quota, budget, budgetChanged),
    ),
  };
}

function setEnabled(
  ctx: AccessKeyContext,
  aggregateId: unknown,
  keyId: unknown,
  enabled: unknown,
): KeyUpdateResult {
  const aggregate = requireAggregate(ctx, aggregateId);
  const row = ctx.repository.findRow(aggregate.id, keyId);
  if (!row) throw keyNotFound();
  ctx.repository.transaction(() => {
    ctx.repository.updateEnabled(row.id, enabled, new Date(ctx.clock()).toISOString());
  });
  const updated = ctx.repository.findRow(aggregate.id, row.id);
  // 更新后回读；缺行属数据库异常（base 在 keyView 读空行抛 TypeError，500）。
  if (!updated) throw new TypeError('密钥回读失败');
  return {
    key: keyView(updated, aggregate.kind),
    audit: auditKey(updated, aggregate, ['enabled']),
  };
}

function rotate(
  ctx: AccessKeyContext,
  aggregateId: unknown,
  keyId: unknown,
  input: KeyInput,
  { baseUrl = '' }: KeyMutationOptions = {},
): KeyRotateResult {
  const aggregate = requireAggregate(ctx, aggregateId);
  const row = ctx.repository.findRow(aggregate.id, keyId);
  if (!row) throw keyNotFound();
  const custom = validateValue(input.value);
  const value = custom || generateAccessToken();
  if (value.length > 128) fieldError('body.value', '密钥需为 16–128 个可打印字符');
  const encrypted = encryptValue(ctx, value);
  if (ctx.repository.findByDigest(aggregate.id, encrypted.keyDigest, { excludeId: row.id })) {
    throw conflictError('body.value', '密钥已存在');
  }
  // 链接生成异常时在事务前失败，避免旧值已失效而客户端拿不到新值。
  const url = keyUrl(ctx, aggregate.id, value, baseUrl);
  ctx.repository.transaction(() => {
    ctx.repository.updateSecret(row.id, {
      ...encrypted,
      updatedAt: new Date(ctx.clock()).toISOString(),
    });
  });
  const updated = ctx.repository.findRow(aggregate.id, row.id);
  // 轮换后回读；缺行属数据库异常（base 在 keyView 读空行抛 TypeError，500）。
  if (!updated) throw new TypeError('密钥回读失败');
  return {
    key: keyView(updated, aggregate.kind),
    secret: value,
    url,
    audit: auditKey(updated, aggregate, ['value']),
  };
}

function remove(
  ctx: AccessKeyContext,
  aggregateId: unknown,
  keyId: unknown,
): { deleted: boolean; audit: Record<string, unknown> } {
  const aggregate = requireAggregate(ctx, aggregateId);
  const row = ctx.repository.findRow(aggregate.id, keyId);
  if (!row) throw keyNotFound();
  ctx.repository.transaction(() => {
    ctx.repository.deleteRow(row.id);
    ctx.repository.clearKeyBudgetMarker(row.id);
  });
  // 删除密钥即清理其内存配额状态；在途请求结束时只减旧状态。
  forgetQuota(ctx, row.id);
  return { deleted: true, audit: auditKey(row, aggregate, []) };
}

function link(
  ctx: AccessKeyContext,
  aggregateId: unknown,
  keyId: unknown,
  { baseUrl = '', input }: KeyMutationOptions = {},
): KeyLinkResult {
  const aggregate = requireAggregate(ctx, aggregateId);
  const row = ctx.repository.findRow(aggregate.id, keyId);
  if (!row) throw keyNotFound();
  if (!Number(row.enabled)) {
    throw new HttpError(409, '启用密钥后可复制', { code: 'key_disabled' });
  }
  const full = ctx.repository.findLinkRow(aggregate.id);
  if (!full || !full.enabled) {
    throw new HttpError(409, '启用聚合后可复制', { code: 'aggregate_disabled' });
  }
  if (isAggregateExpired(full.expires_at)) {
    throw new HttpError(409, '聚合到期，链接不可用', { code: 'aggregate_expired' });
  }
  const value = ctx.crypto.decryptSecret(row.key_cipher);
  if (!value) throw secretKeyMissing();
  return {
    url: keyUrl(ctx, aggregate.id, value, baseUrl, input),
    audit: auditKey(row, aggregate, []),
  };
}

function defaultSecret(ctx: AccessKeyContext, aggregateId: unknown): string {
  const row = ctx.repository.firstEnabledRow(aggregateId);
  if (!row) return '';
  const value = ctx.crypto.decryptSecret(row.key_cipher);
  return typeof value === 'string' ? value : '';
}

/** 凭据值卫生（与 auth.ts 同域）：长度 1–512 且不含 C0 / DEL 控制字符。 */
function usableSecretValue(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 512) return false;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function latestEnabledSecret(
  ctx: AccessKeyContext,
  aggregateId: unknown,
): AggregateCredentialSecret {
  let aggregate: ReturnType<AccessKeyRepository['findAggregateRow']>;
  try {
    aggregate = ctx.repository.findAggregateRow(aggregateId);
  } catch {
    return { kind: 'unavailable' };
  }
  // 未迁移访问密钥的聚合公开端点 fail-closed 404，凭据端口不得报 no_keys 以免与匿名可读提示矛盾。
  if (!aggregate || Number(aggregate.access_keys_migrated) !== 1) {
    return { kind: 'unavailable' };
  }
  let total: number;
  try {
    total = ctx.repository.countRows(aggregateId);
  } catch {
    return { kind: 'unavailable' };
  }
  if (total === 0) return { kind: 'no_keys' };
  let row: ReturnType<AccessKeyRepository['maxEnabledRow']>;
  try {
    row = ctx.repository.maxEnabledRow(aggregateId);
  } catch {
    return { kind: 'unavailable' };
  }
  if (!row) return { kind: 'unavailable' };
  let value: unknown;
  try {
    value = ctx.crypto.decryptSecret(row.key_cipher);
  } catch {
    return { kind: 'unavailable' };
  }
  if (!usableSecretValue(value)) return { kind: 'unavailable' };
  return { kind: 'secret', value };
}

function countsForAggregates(
  ctx: AccessKeyContext,
): Map<number, { keyCount: number; enabledKeyCount: number }> {
  const map = new Map<number, { keyCount: number; enabledKeyCount: number }>();
  for (const row of ctx.repository.countKeysForAggregates()) {
    map.set(Number(row.aggregate_id), {
      keyCount: Number(row.total) || 0,
      enabledKeyCount: Number(row.enabled) || 0,
    });
  }
  return map;
}

function recordUsage(ctx: AccessKeyContext, keyId: unknown): void {
  try {
    ctx.repository.touchUsage(keyId, ctx.clock());
  } catch (err) {
    const error = err as { name?: unknown; code?: unknown } | null | undefined;
    ctx.logger.warn('密钥统计写入失败', {
      keyId: Number(keyId),
      name: error?.name,
      code: error?.code,
    });
  }
}

export function createAccessKeyService({
  repository,
  crypto,
  clock = Date.now,
  quotaState = null,
}: AccessKeyServiceDeps = {}): AccessKeyService {
  if (!repository || !crypto) throw new Error('访问密钥服务需要 repository 与 crypto');
  const ctx: AccessKeyContext = {
    repository,
    crypto,
    clock,
    quotaState,
    logger: moduleLogger(LOG_MODULE),
  };
  return {
    list: (aggregateId) => listKeys(ctx, aggregateId),
    create: (aggregateId, input, options) => createKey(ctx, aggregateId, input, options),
    update: (aggregateId, keyId, input) => updateKey(ctx, aggregateId, keyId, input),
    setEnabled: (aggregateId, keyId, enabled) => setEnabled(ctx, aggregateId, keyId, enabled),
    rotate: (aggregateId, keyId, input, options) => rotate(ctx, aggregateId, keyId, input, options),
    remove: (aggregateId, keyId) => remove(ctx, aggregateId, keyId),
    link: (aggregateId, keyId, options) => link(ctx, aggregateId, keyId, options),
    keyAvailable: () => Boolean(ctx.crypto.keyPresent),
    assertLegacyTokenUsable: (aggregateId, token) =>
      assertLegacyTokenUsable(ctx, aggregateId, token),
    migrateAll: () => migrateAll(ctx),
    ensureMigrated: (aggregateId) => ensureMigrated(ctx, aggregateId),
    bootstrapAggregate: (aggregateId) => bootstrapAggregate(ctx, aggregateId),
    createInitialKey: (aggregateId, token) => createInitialKey(ctx, aggregateId, token),
    syncLegacyToken: (aggregateId, token) => syncLegacyToken(ctx, aggregateId, token),
    defaultSecret: (aggregateId) => defaultSecret(ctx, aggregateId),
    latestEnabledSecret: (aggregateId) => latestEnabledSecret(ctx, aggregateId),
    countsForAggregates: () => countsForAggregates(ctx),
    recordUsage: (keyId) => recordUsage(ctx, keyId),
  };
}
