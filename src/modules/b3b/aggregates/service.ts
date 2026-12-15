/* B3b aggregates 3.0 管理服务：CRUD/预览/链接 + profile/预算子服务。 */
import { HttpError } from '../../../infra/errors.js';
import { readPagination, paginationOf } from '../service.js';
import type { PageQuery } from '../pagination.js';
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import {
  AGGREGATE_KINDS,
  DEFAULT_AGGREGATE_OPTIONS,
  buildAggregateNormalizeDeps,
  normalizeAggregateInputV3,
  normalizeAiModelWeights,
  normalizeAiStrategy,
  validationError,
} from './normalize.js';
import type { AggregateNormalizeInput } from './normalize.js';
import { createAccessKeyAuth } from './access-keys/auth.js';
import { createAccessKeyRepository, type AccessKeyRepository } from './access-keys/repository.js';
import { createAccessKeyService, type AccessKeyService } from './access-keys/service.js';
import type { AccessKeyQuotaState } from './access-keys/support.js';
import { createAggregateRepository } from './repository.js';
import { createAggregateDataRepository } from './repository-data.js';
import type { AggregateRow } from './repository.js';
import {
  aggregateSubscriptionNames,
  createAggregateViews,
  type InternalAggregate,
} from './views.js';
import { createProfileHelpers } from './content.js';
import { createProfileVersionStore } from './versions.js';
import { createAggregatePreview } from './preview.js';
import { createSubstoreGateway } from './gateway.js';
import { buildAggregateLink, getFormats, legacyAggregatePath } from './links.js';
import type { AggregateLinkResult, LinkOptionsInput } from './links.js';
import { createNodeStatsService } from './node-stats/service.js';
import { normalizeProfileConfigCore } from '../../profile/service.js';
import { readVersionRetention } from '../service.js';
import { createAggregateProfileService } from './service-profile.js';
import { createAggregateMutationService } from './service-mutations.js';
import type { SubstoreClient, SubstoreRequestOptions } from '../substore-client.js';
import type { B3bCrypto } from '../crypto.js';
import type { PlatformDatabase } from '../../../types/db.js';

const EXPIRY_WARNING = '有效期已过，已自动停用';
const KIND_SET = new Set(AGGREGATE_KINDS);
const AUTO_TOKEN_WARNINGS = new Set([
  'AI 聚合必须启用访问密钥，已自动生成',
  '整包配置必须启用访问密钥，已自动生成',
]);

type AggregateServiceRepository = ReturnType<typeof createAggregateRepository> &
  ReturnType<typeof createAggregateDataRepository>;

interface NotificationDeliveryLike {
  dispatch?: (...args: unknown[]) => { queued?: unknown } | null | undefined;
}

type NodeStatsApi = Pick<ReturnType<typeof createNodeStatsService>, 'qualityView' | 'dispose'>;
interface AggregateRuntimeContext {
  db: PlatformDatabase;
  repository: AggregateServiceRepository;
  accessKeyRepository: AccessKeyRepository;
  accessKeys: AccessKeyService;
  accessKeyAuth: ReturnType<typeof createAccessKeyAuth>;
  views: ReturnType<typeof createAggregateViews>;
  content: ReturnType<typeof createProfileHelpers>;
  versions: ReturnType<typeof createProfileVersionStore>;
  gateway: ReturnType<typeof createSubstoreGateway>;
  clock: () => number;
  nodeStats: NodeStatsApi;
  normalizeDeps: ReturnType<typeof buildAggregateNormalizeDeps>;
  preview: (input: unknown, baseUrl: unknown) => Promise<Record<string, unknown>>;
  requireInternal: (id: unknown) => InternalAggregate;
}
export interface AggregateServiceDeps {
  db?: PlatformDatabase;
  crypto?: B3bCrypto;
  substore?: SubstoreClient;
  clock?: () => number;
  quotaState?: AccessKeyQuotaState | null;
  notificationDelivery?: NotificationDeliveryLike | null;
}

type ListQuery = PageQuery & { kind?: unknown; q?: unknown };
type Ctx = AggregateRuntimeContext;
type Inp = AggregateNormalizeInput;
type UpdateArgs = [id: unknown, input?: Inp, expectedRevision?: unknown];
type BuildLinkArgs = [id: unknown, input: LinkOptionsInput | null | undefined, baseUrl: unknown];
type GatewayArgs = [
  name: unknown,
  subscriptions: unknown,
  options?: { displayName?: unknown; force?: boolean },
];
type ProfileContentOptions = { baseUrl?: unknown; maskTokens?: boolean; createLinks?: boolean };
type Agg = InternalAggregate;
type DetailOpts = { detail: boolean };

function notFound(): HttpError {
  return new HttpError(404, '聚合配置不存在', { code: 'not_found' });
}

function badKind(): HttpError {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: 'body.kind', message: '未知的聚合类型' }],
  });
}

function slugConflict(): HttpError {
  return new HttpError(409, '该公开链接已被使用', {
    code: 'conflict',
    fieldErrors: [{ path: 'body.slug', message: '公开链接已被使用' }],
  });
}

function conflictResult(row: AggregateRow | null) {
  return { conflict: true, currentRevision: Number(row?.revision || 0) };
}

function auditSummary(aggregate: InternalAggregate) {
  return {
    kind: aggregate.kind,
    slug: aggregate.slug,
    ruleCount: Array.isArray(aggregate.ruleIds) ? aggregate.ruleIds.length : 0,
    hasAccessToken: Boolean(aggregate.accessToken),
  };
}

function internalOf(
  ctx: AggregateRuntimeContext,
  row: AggregateRow | null,
): InternalAggregate | null {
  return row ? ctx.views.rowToAggregate(row) : null;
}

function requireInternal(ctx: AggregateRuntimeContext, id: unknown): InternalAggregate {
  const aggregate = internalOf(ctx, ctx.repository.findRowById(id));
  if (!aggregate) throw notFound();
  return aggregate;
}

function normalizeOrThrow(
  ctx: AggregateRuntimeContext,
  input: AggregateNormalizeInput,
  existing: InternalAggregate | null,
) {
  const result = normalizeAggregateInputV3(input, existing, ctx.normalizeDeps);
  if (result.errors.length) throw validationError(result);
  return result;
}

function applyTokenSemantics(
  input: { accessToken?: unknown },
  value: InternalAggregate,
): InternalAggregate {
  if (input.accessToken === null || input.accessToken === '') return { ...value, accessToken: '' };
  return value;
}

function applyCreateExpiry(value: InternalAggregate, warnings: string[]): InternalAggregate {
  if (!isAggregateExpired(value.expiresAt)) return value;
  if (value.enabled) {
    warnings.push(EXPIRY_WARNING);
    return { ...value, enabled: false };
  }
  return value;
}

function applyUpdateExpiry(
  existing: InternalAggregate,
  value: InternalAggregate,
  warnings: string[],
): InternalAggregate {
  if (!value.enabled) return value;
  if (isAggregateExpired(existing.expiresAt) || isAggregateExpired(value.expiresAt)) {
    warnings.push(EXPIRY_WARNING);
    return { ...value, enabled: false };
  }
  return value;
}

/**
 * R-05：已迁移聚合的旧列镜像只由密钥表维护。编辑保存未显式提交 accessToken 时，
 * 不采用 normalizer 为 AI/整包自动生成的值，避免写入无密钥行对应的影子令牌。
 */
function applyMirrorInvariant(
  existing: InternalAggregate,
  input: { accessToken?: unknown },
  normalized: { warnings: string[] },
  value: InternalAggregate,
): boolean {
  if (!existing.accessKeysMigrated || input.accessToken !== undefined) return false;
  value.accessToken = existing.accessToken;
  for (let index = normalized.warnings.length - 1; index >= 0; index -= 1) {
    if (AUTO_TOKEN_WARNINGS.has(normalized.warnings[index])) normalized.warnings.splice(index, 1);
  }
  return true;
}

async function ensureSubstoreCollection(
  ctx: AggregateRuntimeContext,
  id: unknown,
  value: InternalAggregate,
): Promise<void> {
  if (value.kind !== 'substore' || !aggregateSubscriptionNames(value).length) return;
  await ctx.gateway.ensureAggregateCollection(
    ctx.gateway.aggregateCollectionName(id),
    aggregateSubscriptionNames(value),
    { displayName: value.name },
  );
}

function list(ctx: AggregateRuntimeContext, query: ListQuery = {}) {
  const { page, pageSize } = readPagination(query);
  const kind = String(query.kind || '').trim();
  if (kind && !KIND_SET.has(kind)) throw badKind();
  const q = String(query.q || '')
    .trim()
    .slice(0, 100);
  let rows = ctx.repository
    .listRows()
    .map((row) => internalOf(ctx, row))
    .filter((aggregate): aggregate is InternalAggregate => aggregate !== null);
  if (kind) rows = rows.filter((aggregate) => aggregate.kind === kind);
  if (q) {
    rows = rows.filter((aggregate) =>
      [
        aggregate.name,
        aggregate.slug,
        legacyAggregatePath(aggregate),
        ...aggregateSubscriptionNames(aggregate),
      ]
        .join('\n')
        .includes(q),
    );
  }
  const total = rows.length;
  const slice = rows.slice((page - 1) * pageSize, page * pageSize);
  return {
    items: slice.map((aggregate) => ctx.views.serializeView(aggregate)),
    pagination: paginationOf({ page, pageSize, total }),
    meta: { formats: getFormats() },
  };
}

function get(ctx: AggregateRuntimeContext, id: unknown) {
  const aggregate = requireInternal(ctx, id);
  return {
    aggregate: ctx.views.serializeView(aggregate, { detail: true }),
    revision: aggregate.revision,
  };
}

async function create(ctx: AggregateRuntimeContext, input: AggregateNormalizeInput = {}) {
  if (!KIND_SET.has(String(input.kind))) throw badKind();
  const { warnings, value } = normalizeOrThrow(ctx, input, null);
  const safeValue = applyCreateExpiry(applyTokenSemantics(input, value), warnings);
  if (ctx.repository.slugTaken(safeValue.slug)) throw slugConflict();
  const id = ctx.repository.insertAggregate({
    ...safeValue,
    hidden: false,
    now: new Date(ctx.clock()).toISOString(),
  });
  let aggregate = internalOf(ctx, ctx.repository.findRowById(id));
  if (!aggregate) throw new TypeError('聚合写入后回读失败');
  try {
    await ensureSubstoreCollection(ctx, id, safeValue);
  } catch (err) {
    ctx.repository.deleteAggregateCas(id, aggregate.revision);
    throw err;
  }
  try {
    ctx.accessKeys.bootstrapAggregate(id);
  } catch {
    warnings.push('access_key_migrate_failed');
  }
  if (aggregate.kind === 'profile') {
    ctx.content.prepareLinks(aggregate.config);
    const version = ctx.versions.recordSafe(aggregate, { source: 'manual', actor: 'admin' });
    if (version.warning) warnings.push(version.warning);
  }
  aggregate = internalOf(ctx, ctx.repository.findRowById(id));
  if (!aggregate) throw new TypeError('聚合写入后回读失败');
  return {
    aggregate: ctx.views.serializeView(aggregate, { detail: true }),
    warnings,
    audit: auditSummary(aggregate),
  };
}

function syncUpdatedAccessToken(
  ctx: AggregateRuntimeContext,
  id: unknown,
  existing: InternalAggregate,
  input: { accessToken?: unknown },
  value: InternalAggregate,
  warnings: string[],
): void {
  if (input.accessToken === undefined) return;
  try {
    ctx.accessKeys.syncLegacyToken(id, value.accessToken);
  } catch (err) {
    const error = err as { extra?: { code?: unknown } } | null | undefined;
    if (error?.extra?.code === 'secret_key_missing') {
      // 没有 secret.key 时无法加密新密钥：保持旧列回退（marker=0），
      // 单密钥语义与升级前一致；新密钥 API 仍会 503 拒绝。
      ctx.accessKeyRepository.setMigrated(id, false);
    } else {
      ctx.accessKeyRepository.setLegacyMirror(id, existing.accessToken || null);
    }
    warnings.push('access_key_sync_failed');
  }
}

async function update(ctx: Ctx, id: unknown, input: Inp = {}, expectedRevision: unknown) {
  const existing = requireInternal(ctx, id);
  if (input.kind !== undefined && input.kind !== existing.kind) {
    throw new HttpError(422, '聚合类型创建后不可变更', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.kind', message: '聚合类型创建后不可变更' }],
    });
  }
  const normalized = normalizeOrThrow(ctx, input, existing);
  const value = applyTokenSemantics(input, normalized.value);
  value.kind = existing.kind;
  const mirrorManagedByKeys = applyMirrorInvariant(existing, input, normalized, value);
  if (ctx.repository.slugTaken(value.slug, { excludeId: id })) throw slugConflict();
  const safeValue = applyUpdateExpiry(existing, value, normalized.warnings);
  await ensureSubstoreCollection(ctx, id, safeValue);
  const result = ctx.repository.updateAggregateCas(
    id,
    expectedRevision,
    {
      ...safeValue,
      hidden: existing.hidden,
      collection: existing.collection,
      ruleIds: existing.kind === 'rules' ? safeValue.ruleIds : existing.ruleIds,
      rulePolicies: existing.rulePolicies,
    },
    new Date(ctx.clock()).toISOString(),
  );
  if (Number(result.changes || 0) !== 1) return conflictResult(ctx.repository.findRowById(id));
  syncUpdatedAccessToken(ctx, id, existing, input, safeValue, normalized.warnings);
  // 保存后由密钥表重写镜像（第一枚启用密钥；零启用= NULL），修复历史影子令牌。
  if (mirrorManagedByKeys) ctx.accessKeys.refreshMirror(id);
  // 配置/revision/启停变化后旧快照一律失效（与旧 updateAggregate 同口径）。
  ctx.repository.clearSubscriptionContentCache(id);
  ctx.repository.clearTvboxCache(id);
  let updated = internalOf(ctx, ctx.repository.findRowById(id));
  if (!updated) throw new TypeError('聚合回读失败');
  if (updated.kind === 'profile') {
    ctx.content.prepareLinks(updated.config);
    const version = ctx.versions.recordSafe(updated, {
      source: 'manual',
      actor: 'admin',
      previousConfig: existing.config,
    });
    if (version.warning) normalized.warnings.push(version.warning);
  }
  if (
    !updated.accessToken &&
    (input.accessToken === null || input.accessToken === '') &&
    (updated.kind === 'profile' || updated.kind === 'ai')
  ) {
    normalized.warnings.push('public_link_disabled：公开链接将不可用，请重新设置访问密钥');
  }
  updated = internalOf(ctx, ctx.repository.findRowById(id));
  if (!updated) throw new TypeError('聚合回读失败');
  return {
    aggregate: ctx.views.serializeView(updated, { detail: true }),
    warnings: normalized.warnings,
    audit: auditSummary(updated),
  };
}

async function remove(ctx: AggregateRuntimeContext, id: unknown, expectedRevision: unknown) {
  const existing = requireInternal(ctx, id);
  const collection =
    existing.kind === 'substore' && aggregateSubscriptionNames(existing).length
      ? ctx.gateway.aggregateCollectionName(existing.id)
      : '';
  const result = ctx.repository.deleteAggregateCas(id, expectedRevision);
  if (Number(result.changes || 0) !== 1) return conflictResult(ctx.repository.findRowById(id));
  ctx.repository.clearSubscriptionContentCache(id);
  ctx.repository.clearTvboxCache(id);
  if (collection) void ctx.gateway.deleteAggregateCollection(collection).catch(() => {});
  return { deleted: true, audit: auditSummary(existing) };
}

async function previewConfig(ctx: AggregateRuntimeContext, input: unknown, baseUrl: unknown) {
  try {
    return await ctx.preview(input, baseUrl);
  } catch (err) {
    if (err instanceof HttpError && err.status === 503) {
      throw new HttpError(502, '上游服务错误', { code: 'upstream_error' });
    }
    throw err;
  }
}

function buildLink(
  ctx: AggregateRuntimeContext,
  id: unknown,
  input: LinkOptionsInput | null | undefined,
  baseUrl: unknown,
): { link: AggregateLinkResult; audit: { format: string; hasAccessToken: boolean } } {
  const aggregate = requireInternal(ctx, id);
  const accessToken = ctx.accessKeys.defaultSecret(aggregate.id);
  const link = buildAggregateLink({
    baseUrl,
    aggregate: { ...aggregate, accessToken },
    input: input || {},
  });
  return {
    link,
    audit: { format: link.format?.id || '', hasAccessToken: Boolean(accessToken) },
  };
}

/** 统计服务：视图通过可变 reader 读取，避免每请求解析正文。 */
function createRuntimeNodeStats({
  db,
  clock,
  repository,
  notificationDelivery,
}: {
  db: PlatformDatabase;
  clock: () => number;
  repository: AggregateServiceRepository;
  notificationDelivery: NotificationDeliveryLike | null;
}): NodeStatsApi {
  return createNodeStatsService({
    db,
    clock,
    isSubscriptionEnabled: (name: string) => repository.isSubscriptionEnabled(name),
    dispatch:
      typeof notificationDelivery?.dispatch === 'function' ? notificationDelivery.dispatch : null,
  });
}

// 启动时把存量 access_token 回填为默认密钥；失败保持标记 0，旧列继续回退。
type RuntimeDeps = {
  db: PlatformDatabase;
  crypto: B3bCrypto;
  substore: SubstoreClient;
  clock: () => number;
  quotaState: AccessKeyQuotaState | null;
  notificationDelivery: NotificationDeliveryLike | null;
};

function createRuntime(deps: RuntimeDeps) {
  const { db, crypto, substore, clock, quotaState, notificationDelivery } = deps;
  const repository = Object.freeze({
    ...createAggregateRepository(db),
    ...createAggregateDataRepository(db),
  });
  const accessKeyRepository = createAccessKeyRepository(db);
  const accessKeys = createAccessKeyService({
    repository: accessKeyRepository,
    crypto,
    clock,
    quotaState,
  });
  const accessKeyAuth = createAccessKeyAuth({ repository: accessKeyRepository, crypto });
  const gateway = createSubstoreGateway(substore);
  const nodeStats = createRuntimeNodeStats({ db, clock, repository, notificationDelivery });
  // prettier-ignore
  const qualityReader = { read: (aggregate: Agg, options: DetailOpts) => nodeStats.qualityView(aggregate, options) };
  const views = createAggregateViews(repository, {
    AGGREGATE_KINDS,
    DEFAULT_AGGREGATE_OPTIONS,
    normalizeAiStrategy,
    normalizeAiModelWeights,
    normalizeProfileConfig: normalizeProfileConfigCore,
    BEHAVIORS: ['classical', 'domain', 'ipcidr'],
    FORMATS: ['text', 'yaml'],
    qualityView: (aggregate: Agg, options: DetailOpts) => qualityReader.read(aggregate, options),
  });
  const content = createProfileHelpers({ repository, views, crypto, clock });
  const versions = createProfileVersionStore({
    repository,
    content,
    clock,
    readRetention: () => readVersionRetention(db),
  });
  const ctx: AggregateRuntimeContext = {
    db,
    repository,
    accessKeyRepository,
    accessKeys,
    accessKeyAuth,
    views,
    content,
    versions,
    gateway,
    clock,
    nodeStats,
    normalizeDeps: buildAggregateNormalizeDeps({ repository, views }),
    preview: createAggregatePreview({
      views,
      repository,
      content,
      substore: gateway,
      normalizeRaw: (input: Inp) => normalizeAggregateInputV3(input, null, ctx.normalizeDeps),
    }),
    requireInternal: (id: unknown) => requireInternal(ctx, id),
  };
  accessKeys.migrateAll();
  return ctx;
}

function createChildServices({
  db,
  ctx,
  clock,
}: {
  db: PlatformDatabase;
  ctx: AggregateRuntimeContext;
  clock: () => number;
}) {
  const profileService = createAggregateProfileService({
    db,
    repository: ctx.repository,
    views: ctx.views,
    content: ctx.content,
    versions: ctx.versions,
    requireInternal: ctx.requireInternal,
    accessKeys: ctx.accessKeys,
  });
  const mutations = createAggregateMutationService({
    db,
    repository: ctx.repository,
    views: ctx.views,
    clock,
    requireInternal: ctx.requireInternal,
  });
  return { profileService, mutations };
}

export function createAggregatesServices({
  db,
  crypto,
  substore,
  clock = Date.now,
  quotaState = null,
  notificationDelivery = null,
}: AggregateServiceDeps = {}) {
  if (!db) throw new Error('createAggregatesServices 需要 db');
  if (!crypto) throw new Error('createAggregatesServices 需要 crypto');
  if (!substore) throw new Error('createAggregatesServices 需要 substore');
  const ctx = createRuntime({ db, crypto, substore, clock, quotaState, notificationDelivery });
  const { profileService, mutations } = createChildServices({ db, ctx, clock });
  return {
    list: (...args: [query?: ListQuery]) => list(ctx, ...args),
    get: (...args: [id: unknown]) => get(ctx, ...args),
    create: (...args: [input?: AggregateNormalizeInput]) => create(ctx, ...args),
    update: (...args: UpdateArgs) => update(ctx, ...args),
    remove: (...args: [id: unknown, expectedRevision: unknown]) => remove(ctx, ...args),
    preview: (...args: [input: unknown, baseUrl: unknown]) => previewConfig(ctx, ...args),
    buildLink: (...args: BuildLinkArgs) => buildLink(ctx, ...args),
    ...profileService,
    ...mutations,
    serialize: (aggregate: InternalAggregate | null, options?: { detail?: boolean }) =>
      ctx.views.serializeView(aggregate, options),
    accessKeys: ctx.accessKeys,
    accessKeyAuth: ctx.accessKeyAuth,
    internalOf: (row: AggregateRow | null) => internalOf(ctx, row),
    // 公开订阅输出（B6a）复用同一套内部聚合/视图/链接生成逻辑，不直接读旧 db。
    findInternalBySlug: (slug: unknown) => internalOf(ctx, ctx.repository.findRowBySlug(slug)),
    findInternalById: (id: unknown) => internalOf(ctx, ctx.repository.findRowById(id)),
    buildPublicProfileContent: (aggregate: InternalAggregate, options: ProfileContentOptions) =>
      ctx.content.buildProfileContent(aggregate, options),
    preparePublicProfileLinks: (config: { subscriptions?: unknown } | null | undefined) =>
      ctx.content.prepareLinks(config),
    findPublicResource: (id: unknown) => ctx.views.findResourceById(id),
    listPublicResourcesByKind: (kind: unknown) =>
      ctx.repository.listResourceRowsByKind(kind).map((row) => ctx.views.rowToResource(row)),
    isSubscriptionEnabled: (name: unknown) => ctx.repository.isSubscriptionEnabled(name),
    publicGateway: {
      ensureAggregateCollection: (...args: GatewayArgs) =>
        ctx.gateway.ensureAggregateCollection(...args),
      aggregateCollectionName: (id: unknown) => ctx.gateway.aggregateCollectionName(id),
    },
    publicSubstore: {
      request: (pathname: string, options?: SubstoreRequestOptions) =>
        substore.request(pathname, options),
    },
    nodeStats: ctx.nodeStats,
    repository: ctx.repository,
    dispose() {
      ctx.nodeStats.dispose();
    },
  };
}
