/* B3b aggregates 3.0 管理服务：CRUD/预览/链接 + profile/预算子服务。 */
import { HttpError } from '../../../infra/errors.js';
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
import { secretKeyMissing } from './access-keys/support.js';
import type { AccessKeyQuotaState } from './access-keys/support.js';
import { badKind, createAggregateRepository, parseAggregateListQuery } from './repository.js';
import { createAggregateDataRepository } from './repository-data.js';
import type { AggregateListQuery, AggregateRow } from './repository.js';
import {
  aggregateSubscriptionNames,
  createAggregateViews,
  type InternalAggregate,
} from './views.js';
import { createProfileHelpers } from './content.js';
import { createProfileVersionStore } from './versions.js';
import { createAggregatePreview } from './preview.js';
import { createSubstoreGateway } from './gateway.js';
import { buildAggregateLink } from './links.js';
import type { AggregateLinkResult, LinkOptionsInput } from './links.js';
import { createNodeStatsService } from './node-stats/service.js';
import { createSpeedtestRuntime, type SpeedtestRuntime } from './speedtest/content-source.js';
import { normalizeProfileConfigCore } from '../../profile/service.js';
import { readVersionRetention } from '../service.js';
import {
  appendPublicLinkDisabledWarning,
  createAggregateChildServices,
  createAggregateProfileService,
  prepareUpdatedProfileVersion,
  resolveExistingSubscriptionNames,
} from './service-profile.js';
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
export interface AggregateRuntimeContext {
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
  speedtest: SpeedtestRuntime;
  normalizeDeps: ReturnType<typeof buildAggregateNormalizeDeps>;
  preview: (input: unknown, baseUrl: unknown) => Promise<Record<string, unknown>>;
  requireInternal: (id: unknown) => InternalAggregate;
  resolveExistingSubscriptions: (names: string[]) => Promise<Set<string>>;
  reconcileSubscriptions: (() => Promise<unknown>) | null;
}
export interface AggregateServiceDeps {
  db?: PlatformDatabase;
  crypto?: B3bCrypto;
  substore?: SubstoreClient;
  clock?: () => number;
  quotaState?: AccessKeyQuotaState | null;
  notificationDelivery?: NotificationDeliveryLike | null;
  reconcileSubscriptions?: (() => Promise<unknown>) | null;
}

type ListQuery = AggregateListQuery;
type Ctx = AggregateRuntimeContext;
type Inp = AggregateNormalizeInput;
type UpdateArgs = [id: unknown, input?: Inp, expectedRevision?: unknown];
type BuildLinkArgs = [id: unknown, input: LinkOptionsInput | null | undefined, baseUrl: unknown];
type GatewayArgs = [
  name: unknown,
  subscriptions: unknown,
  options?: {
    displayName?: unknown;
    force?: boolean;
    revision?: unknown;
    readCurrentRevision?: (() => unknown) | null;
  },
];
type ProfileContentOptions = { baseUrl?: unknown; maskTokens?: boolean; createLinks?: boolean };
type Agg = InternalAggregate;
type DetailOpts = { detail: boolean };

function notFound(): HttpError {
  return new HttpError(404, '聚合配置不存在', { code: 'not_found' });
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

function auditSummary(ctx: AggregateRuntimeContext, aggregate: InternalAggregate) {
  return {
    kind: aggregate.kind,
    slug: aggregate.slug,
    ruleCount: Array.isArray(aggregate.ruleIds) ? aggregate.ruleIds.length : 0,
    hasAccessToken: ctx.accessKeyRepository.countEnabled(aggregate.id) > 0,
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
 * R-05：编辑保存未显式提交 accessToken 时，不采用 normalizer 为 AI/整包自动生成的值，
 * 避免产生无密钥行对应的影子令牌；令牌只能由密钥表维护，不再写旧列。
 */
function suppressAutoToken(
  existing: InternalAggregate,
  input: { accessToken?: unknown },
  normalized: { warnings: string[] },
  value: InternalAggregate,
): void {
  if (input.accessToken !== undefined) return;
  value.accessToken = existing.accessToken;
  for (let index = normalized.warnings.length - 1; index >= 0; index -= 1) {
    if (AUTO_TOKEN_WARNINGS.has(normalized.warnings[index])) normalized.warnings.splice(index, 1);
  }
}

// prettier-ignore
async function ensureSubstoreCollection(ctx: AggregateRuntimeContext, id: unknown, value: InternalAggregate, force = false): Promise<void> {
  if (value.kind !== 'substore' || !aggregateSubscriptionNames(value).length) return;
  const revision = () => ctx.repository.findRowById(id)?.revision;
  const options = { displayName: value.name, force, revision: revision(), readCurrentRevision: revision };
  const collection = ctx.gateway.aggregateCollectionName(id);
  await ctx.gateway.ensureAggregateCollection(collection, aggregateSubscriptionNames(value), options);
}

function list(ctx: AggregateRuntimeContext, query: ListQuery = {}) {
  const { kind, q, enabled, page, pageSize } = parseAggregateListQuery(query);
  return ctx.views.listPage({ kind, q, enabled, page, pageSize });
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
  if (safeValue.accessToken && !ctx.accessKeys.keyAvailable()) throw secretKeyMissing();
  const id = ctx.repository.insertAggregate({
    ...safeValue,
    hidden: false,
    now: new Date(ctx.clock()).toISOString(),
  });
  let aggregate = internalOf(ctx, ctx.repository.findRowById(id));
  if (!aggregate) throw new TypeError('聚合写入后回读失败');
  try {
    if (safeValue.accessToken) ctx.accessKeys.createInitialKey(id, safeValue.accessToken);
    else ctx.accessKeys.bootstrapAggregate(id);
  } catch (err) {
    ctx.repository.deleteAggregateCas(id, aggregate.revision);
    throw err;
  }
  try {
    await ensureSubstoreCollection(ctx, id, safeValue);
  } catch (err) {
    ctx.repository.deleteAggregateCas(id, aggregate.revision);
    throw err;
  }
  if (aggregate.kind === 'profile') {
    const names = ctx.content.configuredSubscriptionNames(aggregate.config);
    const existing = await ctx.resolveExistingSubscriptions(names);
    const prepared = ctx.content.prepareLinks(aggregate.config, existing);
    warnings.push(...prepared.warnings);
  }
  const version = ctx.versions.recordSafe(aggregate, { source: 'manual', actor: 'admin' });
  if (version.warning) warnings.push(version.warning);
  if (aggregate.kind === 'profile') await ctx.reconcileSubscriptions?.().catch(() => {});
  aggregate = internalOf(ctx, ctx.repository.findRowById(id));
  if (!aggregate) throw new TypeError('聚合写入后回读失败');
  return {
    aggregate: ctx.views.serializeView(aggregate, { detail: true }),
    warnings,
    audit: auditSummary(ctx, aggregate),
  };
}

function syncUpdatedAccessToken(
  ctx: AggregateRuntimeContext,
  id: unknown,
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
      // 无 secret.key 时无法加密新密钥：保持未迁移 fail-closed；绝不写回旧列明文。
      ctx.accessKeyRepository.setMigrated(id, false);
    }
    warnings.push('access_key_sync_failed');
  }
}

function rejectKindChange(existing: InternalAggregate, input: Inp): void {
  if (input.kind === undefined || input.kind === existing.kind) return;
  throw new HttpError(422, '聚合类型创建后不可变更', {
    code: 'validation_failed',
    fieldErrors: [{ path: 'body.kind', message: '聚合类型创建后不可变更' }],
  });
}

async function update(ctx: Ctx, id: unknown, input: Inp = {}, expectedRevision: unknown) {
  const existing = requireInternal(ctx, id);
  rejectKindChange(existing, input);
  const normalized = normalizeOrThrow(ctx, input, existing);
  const value = applyTokenSemantics(input, normalized.value);
  value.kind = existing.kind;
  suppressAutoToken(existing, input, normalized, value);
  if (input.accessToken !== undefined) {
    ctx.accessKeys.assertLegacyTokenUsable(id, value.accessToken);
  }
  if (ctx.repository.slugTaken(value.slug, { excludeId: id })) throw slugConflict();
  const safeValue = applyUpdateExpiry(existing, value, normalized.warnings);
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
  // CAS 成功后才同步 Sub-Store 集合；同步失败不回滚本地，给出可恢复告警。
  try {
    await ensureSubstoreCollection(ctx, id, safeValue, true);
  } catch {
    normalized.warnings.push('substore_sync_failed');
  }
  syncUpdatedAccessToken(ctx, id, input, safeValue, normalized.warnings);
  // 配置/revision/启停变化后旧快照一律失效（与旧 updateAggregate 同口径）。
  ctx.repository.clearSubscriptionContentCache(id);
  ctx.repository.clearTvboxCache(id);
  let updated = internalOf(ctx, ctx.repository.findRowById(id));
  if (!updated) throw new TypeError('聚合回读失败');
  await prepareUpdatedProfileVersion({
    content: ctx.content,
    versions: ctx.versions,
    resolveExistingSubscriptions: ctx.resolveExistingSubscriptions,
    existing,
    updated,
    warnings: normalized.warnings,
  });
  if (updated.kind === 'profile') {
    await ctx.reconcileSubscriptions?.().catch(() => {});
  }
  appendPublicLinkDisabledWarning(updated, input.accessToken, normalized.warnings);
  updated = internalOf(ctx, ctx.repository.findRowById(id));
  if (!updated) throw new TypeError('聚合回读失败');
  return {
    aggregate: ctx.views.serializeView(updated, { detail: true }),
    warnings: normalized.warnings,
    audit: auditSummary(ctx, updated),
  };
}

async function remove(ctx: AggregateRuntimeContext, id: unknown, expectedRevision: unknown) {
  const existing = requireInternal(ctx, id);
  const collection =
    existing.kind === 'substore' && aggregateSubscriptionNames(existing).length
      ? ctx.gateway.aggregateCollectionName(existing.id)
      : '';
  let conflictRevision = 0;
  const deleted = ctx.repository.transaction(() => {
    const result = ctx.repository.deleteAggregateCas(id, expectedRevision);
    if (Number(result.changes || 0) === 1) {
      ctx.repository.deleteAggregateVersionsForAggregate(id);
      return true;
    }
    conflictRevision = Number(ctx.repository.findRowById(id)?.revision || 0);
    return false;
  });
  if (!deleted) return { conflict: true, currentRevision: conflictRevision };
  ctx.speedtest.abortAggregate(Number(id)); // 聚合已删除：中止在途测速（T7-5）
  ctx.repository.clearSubscriptionContentCache(id);
  ctx.repository.clearTvboxCache(id);
  if (collection) void ctx.gateway.deleteAggregateCollection(collection).catch(() => {});
  return { deleted: true, audit: auditSummary(ctx, existing) };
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

// 启动时把存量 access_token（含隐藏订阅/隐藏链接）回填为默认密钥；失败保持标记 0 并按零密钥拒绝。
type RuntimeDeps = {
  db: PlatformDatabase;
  crypto: B3bCrypto;
  substore: SubstoreClient;
  clock: () => number;
  quotaState: AccessKeyQuotaState | null;
  notificationDelivery: NotificationDeliveryLike | null;
  reconcileSubscriptions: (() => Promise<unknown>) | null;
};

function buildRuntimeParts(deps: RuntimeDeps) {
  const { db, crypto, substore, clock, quotaState, notificationDelivery } = deps;
  const repository = Object.freeze({
    ...createAggregateRepository(db),
    ...createAggregateDataRepository(db, crypto),
  });
  const accessKeyRepository = createAccessKeyRepository(db);
  const accessKeysArgs = { repository: accessKeyRepository, crypto, clock, quotaState };
  const accessKeys = createAccessKeyService(accessKeysArgs);
  const accessKeyAuth = createAccessKeyAuth({ repository: accessKeyRepository, crypto });
  const gateway = createSubstoreGateway(substore);
  const nodeStats = createRuntimeNodeStats({ db, clock, repository, notificationDelivery });
  const speedtest = createSpeedtestRuntime(db); // 015 测速 // 015 测速
  const qualityReader = {
    read: (aggregate: Agg, options: DetailOpts) => nodeStats.qualityView(aggregate, options),
  };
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
  const readRetention = () => readVersionRetention(db);
  const versions = createProfileVersionStore({ repository, content, clock, readRetention });

  return {
    repository,
    accessKeyRepository,
    accessKeys,
    accessKeyAuth,
    gateway,
    nodeStats,
    speedtest,
    views,
    content,
    versions,
  };
}

function createRuntime(deps: RuntimeDeps) {
  const { db, substore, clock, reconcileSubscriptions } = deps;
  const parts = buildRuntimeParts(deps);
  const { repository, accessKeys, gateway, views, content } = parts;
  const resolveExistingSubscriptions = (names: string[]) =>
    resolveExistingSubscriptionNames({ repository, substore }, names);
  const ctx: AggregateRuntimeContext = {
    db,
    ...parts,
    clock,
    normalizeDeps: buildAggregateNormalizeDeps({ repository, views }),
    preview: createAggregatePreview({
      views,
      repository,
      content,
      substore: gateway,
      normalizeRaw: (input: Inp) => normalizeAggregateInputV3(input, null, ctx.normalizeDeps),
      resolveExistingSubscriptions: (names: string[]) => resolveExistingSubscriptions(names),
    }),
    requireInternal: (id: unknown) => requireInternal(ctx, id),
    resolveExistingSubscriptions,
    reconcileSubscriptions,
  };
  accessKeys.migrateAll();
  return ctx;
}

function buildAggregatesApi(
  ctx: AggregateRuntimeContext,
  profileService: ReturnType<typeof createAggregateProfileService>,
  mutations: ReturnType<typeof createAggregateMutationService>,
  substore: SubstoreClient,
) {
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
    createProfileRequest: (slug: unknown) => {
      const row = ctx.repository.findRowBySlug(slug);
      if (!row || row.kind !== 'profile') return null;
      return ctx.content.openProfileRequest(row);
    },
    buildPublicProfileContent: (aggregate: InternalAggregate, options: ProfileContentOptions) =>
      ctx.content.buildPublicProfileContent(aggregate, options),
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
    speedtest: ctx.speedtest.api(), // 015 测速
    repository: ctx.repository,
    dispose() {
      ctx.nodeStats.dispose();
      ctx.speedtest.dispose();
    },
  };
}

export function createAggregatesServices({
  db,
  crypto,
  substore,
  clock = Date.now,
  quotaState = null,
  notificationDelivery = null,
  reconcileSubscriptions = null,
}: AggregateServiceDeps = {}) {
  if (!db) throw new Error('createAggregatesServices 需要 db');
  if (!crypto) throw new Error('createAggregatesServices 需要 crypto');
  if (!substore) throw new Error('createAggregatesServices 需要 substore');
  const ctx = createRuntime({
    db,
    crypto,
    substore,
    clock,
    quotaState,
    notificationDelivery,
    reconcileSubscriptions,
  });
  const syncSubstore = (a: InternalAggregate) => ensureSubstoreCollection(ctx, a.id, a, true);
  const { profileService, mutations } = createAggregateChildServices({
    db,
    ctx,
    clock,
    syncSubstore,
  });
  return buildAggregatesApi(ctx, profileService, mutations, substore);
}
