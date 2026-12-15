/*
 * 聚合归一化公共段（S4-3 从 src/aggregates.js 的 normalizeAggregateInput 搬移）：
 * 名称 / 类型 / slug / 访问密钥等公共校验，以及最后按原键序组装返回值。
 *
 * 状态传递：createNormalizeContext 产出可变上下文 ctx，各类型分支原地更新
 * ctx.collection / config / ruleIds / rulePolicies / options / accessToken，
 * errors / warnings / fieldErrors 始终是同一组数组；buildNormalizeResult 是 value 的唯一出口。
 */
import { normalizeExpiryInput } from '../../../../shared/aggregate-expiry.js';
import { subscriptionMemberName } from '../../subscription-id.js';
import { AGGREGATE_KINDS, DEFAULT_AGGREGATE_OPTIONS } from './constants.js';

export type AggregateConfigLike = Record<string, unknown> & { format?: string };

export interface AggregateNormalizeInputLike {
  slug?: unknown;
  name?: unknown;
  kind?: unknown;
  enabled?: unknown;
  hidden?: unknown;
  accessToken?: unknown;
  collection?: unknown;
  expiresAt?: unknown;
  subscriptions?: unknown;
  config?: AggregateConfigLike | null;
  options?: Record<string, unknown> | null;
  content?: unknown;
  [key: string]: unknown;
}

export interface ExistingAggregateLike {
  slug?: string;
  name?: string;
  kind?: string;
  enabled?: unknown;
  hidden?: unknown;
  accessToken?: string | null;
  collection?: string;
  expiresAt?: string | null;
  config?: AggregateConfigLike | null;
  ruleIds?: unknown[];
  rulePolicies?: Record<string, unknown> | null;
  options?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface FieldErrorLike {
  field?: string;
  index?: number;
  message?: string;
  [key: string]: unknown;
}

export interface ResourceLike {
  id?: number;
  name?: string;
  kind?: unknown;
  enabled?: unknown;
  ruleType?: unknown;
  behavior?: unknown;
  content?: unknown;
  sourceUrl?: unknown;
  ai?: { auth?: unknown; hasKey?: unknown } | null;
}

export interface NormalizeDepsLike {
  resolveAggregateSlugInput(
    input: AggregateNormalizeInputLike,
    existing: ExistingAggregateLike | null,
    kind: string,
    errors: string[],
    knownKinds: readonly string[],
  ): string;
  findResourceById(id: unknown): ResourceLike | null;
  listResourcesByKind(kind: unknown): unknown[];
  generateAccessToken(): string;
  normalizeProfileConfig(raw: unknown, options?: unknown): { config: Record<string, unknown> };
  normalizeTvboxSpec(raw: unknown): {
    errors: string[];
    warnings: string[];
    value: Record<string, unknown> | null;
  };
  BEHAVIORS: unknown[];
  FORMATS: unknown[];
  [key: string]: unknown;
}

export interface NormalizeContext {
  deps: NormalizeDepsLike;
  errors: string[];
  warnings: string[];
  fieldErrors: FieldErrorLike[];
  slug: string;
  name: string;
  kind: string;
  enabled: unknown;
  hidden: unknown;
  accessToken: string;
  collectionInput: string;
  expiresAt: string | null;
  subscriptions: string[] | null;
  collection: string;
  ruleIds: unknown[];
  rulePolicies: Record<string, unknown>;
  options: Record<string, unknown>;
  config: Record<string, unknown>;
}

interface NormalizeFields {
  name: string;
  kind: string;
  enabled: unknown;
  accessToken: string;
  hidden: unknown;
  collectionInput: string;
  expiresAt: string | null;
  subscriptions: string[] | null;
}

function readSubscriptionNames(value: unknown, errors: string[]): string[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) {
    errors.push('代理订阅列表格式不正确');
    return null;
  }
  const names: string[] = [];
  for (const raw of value) {
    const name = subscriptionMemberName(raw);
    if (!name) continue;
    if (name.includes('/')) {
      errors.push('代理订阅名称不能包含 /');
      continue;
    }
    if (name.length > 128) {
      errors.push('代理订阅名称不能超过 128 个字符');
      continue;
    }
    if (!names.includes(name)) names.push(name);
  }
  if (names.length > 100) errors.push('订阅聚合最多选择 100 条代理订阅');
  return names;
}

function readExpiry(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  errors: string[],
): string | null {
  const raw =
    input.expiresAt === undefined ? (existing ? existing.expiresAt : null) : input.expiresAt;
  const result = normalizeExpiryInput(raw);
  if (result.error) errors.push(result.error);
  return result.value;
}

function readNormalizeFields(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  errors: string[],
): NormalizeFields {
  return {
    name: String(input.name ?? existing?.name ?? '').trim(),
    // 聚合类型创建后不可变更，避免公开路径在客户端使用期间发生变化。
    kind: String(existing ? existing.kind : (input.kind ?? 'substore')),
    enabled:
      input.enabled === undefined ? (existing ? existing.enabled : true) : Boolean(input.enabled),
    accessToken: String(input.accessToken ?? existing?.accessToken ?? '').trim(),
    hidden: input.hidden === undefined ? Boolean(existing?.hidden) : Boolean(input.hidden),
    collectionInput: String(input.collection ?? existing?.collection ?? '').trim(),
    expiresAt: readExpiry(input, existing, errors),
    subscriptions: readSubscriptionNames(
      input.subscriptions !== undefined ? input.subscriptions : existing?.config?.subscriptions,
      errors,
    ),
  };
}

/** 公共校验：错误顺序为 代理订阅 → 名称 → slug → 未知类型 → 访问密钥长度。 */
export function createNormalizeContext(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  deps: NormalizeDepsLike | null = null,
): NormalizeContext {
  if (!deps) throw new Error('createNormalizeContext 需要 deps');
  const errors: string[] = [];
  const warnings: string[] = [];
  const fieldErrors: FieldErrorLike[] = [];

  const { name, kind, enabled, hidden, accessToken, collectionInput, expiresAt, subscriptions } =
    readNormalizeFields(input, existing, errors);

  if (!name) errors.push('名称不能为空');
  if (name.length > 80) errors.push('名称不能超过 80 个字符');

  const submittedSlug =
    input.slug === undefined || input.slug === null ? '' : String(input.slug).trim();
  let slug: string;
  if (existing && submittedSlug && submittedSlug !== existing.slug) {
    slug = String(existing.slug || '');
    errors.push('公开链接创建后不可修改');
    fieldErrors.push({ field: 'slug', message: '公开链接创建后不可修改' });
  } else {
    const slugErrors: string[] = [];
    slug = deps.resolveAggregateSlugInput(input, existing, kind, slugErrors, AGGREGATE_KINDS);
    for (const message of slugErrors) {
      errors.push(message);
      fieldErrors.push({ field: 'slug', message });
    }
  }
  if (!AGGREGATE_KINDS.includes(kind)) errors.push('未知的聚合类型');
  // 只校验本次显式提交的新密钥；编辑时沿用已有短密钥不重新判长度（避免存量被锁死）。
  const tokenInput = input.accessToken === undefined ? '' : String(input.accessToken ?? '').trim();
  if (tokenInput && tokenInput.length < 16) errors.push('访问密钥至少需要 16 个字符');

  return {
    deps,
    errors,
    warnings,
    fieldErrors,
    slug,
    name,
    kind,
    enabled,
    hidden,
    accessToken,
    collectionInput,
    expiresAt,
    subscriptions,
    collection: existing?.collection || '',
    ruleIds: Array.isArray(existing?.ruleIds) ? existing.ruleIds : [],
    rulePolicies: existing?.rulePolicies || {},
    options: existing?.options ? { ...DEFAULT_AGGREGATE_OPTIONS, ...existing.options } : {},
    config: existing?.config && typeof existing.config === 'object' ? existing.config : {},
  };
}

/** 按原键序组装返回值（value 的唯一出口）。 */
export function buildNormalizeResult(ctx: NormalizeContext) {
  return {
    errors: ctx.errors,
    warnings: ctx.warnings,
    fieldErrors: ctx.fieldErrors,
    value: {
      slug: ctx.slug,
      name: ctx.name,
      kind: ctx.kind,
      collection: ctx.collection,
      config: ctx.config,
      ruleIds: ctx.ruleIds,
      rulePolicies: ctx.rulePolicies,
      options: ctx.options,
      accessToken: ctx.accessToken,
      enabled: ctx.enabled,
      hidden: ctx.hidden,
      expiresAt: ctx.expiresAt,
    },
  };
}
