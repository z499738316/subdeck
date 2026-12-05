/* B3b aggregates 3.0 管理服务：CRUD/预览/链接 + profile/预算子服务。 */
import { HttpError } from '../../../infra/errors.js';
import { readPagination, paginationOf } from '../service.js';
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
import { createAggregateRepository } from './repository.js';
import { createAggregateDataRepository } from './repository-data.js';
import { aggregateSubscriptionNames, createAggregateViews } from './views.js';
import { createProfileHelpers } from './content.js';
import { createProfileVersionStore } from './versions.js';
import { createAggregatePreview } from './preview.js';
import { createSubstoreGateway } from './gateway.js';
import { buildAggregateLink, getFormats, legacyAggregatePath } from './links.js';
import { normalizeProfileConfigCore } from '../../profile/service.js';
import { readVersionRetention } from '../service.js';
import { createAggregateProfileService } from './service-profile.js';
import { createAggregateMutationService } from './service-mutations.js';

const EXPIRY_WARNING = '有效期已过，已自动停用';
const KIND_SET = new Set(AGGREGATE_KINDS);

function notFound() {
  return new HttpError(404, '聚合配置不存在', { code: 'not_found' });
}

function badKind() {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: 'body.kind', message: '未知的聚合类型' }],
  });
}

function slugConflict() {
  return new HttpError(409, '该公开链接已被使用', {
    code: 'conflict',
    fieldErrors: [{ path: 'body.slug', message: '公开链接已被使用' }],
  });
}

function conflictResult(row) {
  return { conflict: true, currentRevision: Number(row?.revision || 0) };
}

function auditSummary(aggregate) {
  return {
    kind: aggregate.kind,
    slug: aggregate.slug,
    ruleCount: Array.isArray(aggregate.ruleIds) ? aggregate.ruleIds.length : 0,
    hasAccessToken: Boolean(aggregate.accessToken),
  };
}

function internalOf(ctx, row) {
  return row ? ctx.views.rowToAggregate(row) : null;
}

function requireInternal(ctx, id) {
  const aggregate = internalOf(ctx, ctx.repository.findRowById(id));
  if (!aggregate) throw notFound();
  return aggregate;
}

function normalizeOrThrow(ctx, input, existing) {
  const result = normalizeAggregateInputV3(input, existing, ctx.normalizeDeps);
  if (result.errors.length) throw validationError(result);
  return result;
}

function applyTokenSemantics(input, value) {
  if (input.accessToken === null || input.accessToken === '') return { ...value, accessToken: '' };
  return value;
}

function applyCreateExpiry(value, warnings) {
  if (!isAggregateExpired(value.expiresAt)) return value;
  if (value.enabled) {
    warnings.push(EXPIRY_WARNING);
    return { ...value, enabled: false };
  }
  return value;
}

function applyUpdateExpiry(existing, value, warnings) {
  if (!value.enabled) return value;
  if (isAggregateExpired(existing.expiresAt) || isAggregateExpired(value.expiresAt)) {
    warnings.push(EXPIRY_WARNING);
    return { ...value, enabled: false };
  }
  return value;
}

async function ensureSubstoreCollection(ctx, id, value) {
  if (value.kind !== 'substore' || !aggregateSubscriptionNames(value).length) return;
  await ctx.gateway.ensureAggregateCollection(
    ctx.gateway.aggregateCollectionName(id),
    aggregateSubscriptionNames(value),
    { displayName: value.name },
  );
}

function list(ctx, query = {}) {
  const { page, pageSize } = readPagination(query);
  const kind = String(query.kind || '').trim();
  if (kind && !KIND_SET.has(kind)) throw badKind();
  const q = String(query.q || '')
    .trim()
    .slice(0, 100);
  let rows = ctx.repository.listRows().map((row) => internalOf(ctx, row));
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

function get(ctx, id) {
  const aggregate = requireInternal(ctx, id);
  return {
    aggregate: ctx.views.serializeView(aggregate, { detail: true }),
    revision: aggregate.revision,
  };
}

async function create(ctx, input = {}) {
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
  try {
    await ensureSubstoreCollection(ctx, id, safeValue);
  } catch (err) {
    ctx.repository.deleteAggregateCas(id, aggregate.revision);
    throw err;
  }
  if (aggregate.kind === 'profile') {
    ctx.content.prepareLinks(aggregate.config);
    const version = ctx.versions.recordSafe(aggregate, { source: 'manual', actor: 'admin' });
    if (version.warning) warnings.push(version.warning);
  }
  aggregate = internalOf(ctx, ctx.repository.findRowById(id));
  return {
    aggregate: ctx.views.serializeView(aggregate, { detail: true }),
    warnings,
    audit: auditSummary(aggregate),
  };
}

async function update(ctx, id, input = {}, expectedRevision) {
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
      ruleIds: existing.ruleIds,
      rulePolicies: existing.rulePolicies,
    },
    new Date(ctx.clock()).toISOString(),
  );
  if (Number(result.changes || 0) !== 1) return conflictResult(ctx.repository.findRowById(id));
  // 配置/revision/启停变化后旧快照一律失效（与旧 updateAggregate 同口径）。
  ctx.repository.clearSubscriptionContentCache(id);
  ctx.repository.clearTvboxCache(id);
  let updated = internalOf(ctx, ctx.repository.findRowById(id));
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
  return {
    aggregate: ctx.views.serializeView(updated, { detail: true }),
    warnings: normalized.warnings,
    audit: auditSummary(updated),
  };
}

async function remove(ctx, id, expectedRevision) {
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

async function previewConfig(ctx, input, baseUrl) {
  try {
    return await ctx.preview(input, baseUrl);
  } catch (err) {
    if (err instanceof HttpError && err.status === 503) {
      throw new HttpError(502, '上游服务错误', { code: 'upstream_error' });
    }
    throw err;
  }
}

function buildLink(ctx, id, input, baseUrl) {
  const aggregate = requireInternal(ctx, id);
  const link = buildAggregateLink({ baseUrl, aggregate, input: input || {} });
  return {
    link,
    audit: { format: link.format?.id || '', hasAccessToken: Boolean(aggregate.accessToken) },
  };
}

function createRuntime({ db, crypto, substore, clock }) {
  const repository = Object.freeze({
    ...createAggregateRepository(db),
    ...createAggregateDataRepository(db),
  });
  const gateway = createSubstoreGateway(substore);
  const views = createAggregateViews(repository, {
    AGGREGATE_KINDS,
    DEFAULT_AGGREGATE_OPTIONS,
    normalizeAiStrategy,
    normalizeAiModelWeights,
    normalizeProfileConfig: normalizeProfileConfigCore,
    BEHAVIORS: ['classical', 'domain', 'ipcidr'],
    FORMATS: ['text', 'yaml'],
  });
  const content = createProfileHelpers({ repository, views, crypto, clock });
  const versions = createProfileVersionStore({
    repository,
    content,
    clock,
    readRetention: () => readVersionRetention(db),
  });
  const ctx = {
    db,
    repository,
    views,
    content,
    versions,
    gateway,
    clock,
    normalizeDeps: buildAggregateNormalizeDeps({ repository, views }),
    preview: null,
  };
  ctx.preview = createAggregatePreview({
    views,
    repository,
    content,
    substore: gateway,
    normalizeRaw: (input) => normalizeAggregateInputV3(input, null, ctx.normalizeDeps),
  });
  ctx.requireInternal = (id) => requireInternal(ctx, id);
  return ctx;
}

export function createAggregatesServices({ db, crypto, substore, clock = Date.now } = {}) {
  if (!db) throw new Error('createAggregatesServices 需要 db');
  if (!crypto) throw new Error('createAggregatesServices 需要 crypto');
  const ctx = createRuntime({ db, crypto, substore, clock });
  const profileService = createAggregateProfileService({
    db,
    repository: ctx.repository,
    views: ctx.views,
    content: ctx.content,
    versions: ctx.versions,
    requireInternal: ctx.requireInternal,
  });
  const mutations = createAggregateMutationService({
    db,
    repository: ctx.repository,
    views: ctx.views,
    clock,
    requireInternal: ctx.requireInternal,
  });
  return {
    list: (...args) => list(ctx, ...args),
    get: (...args) => get(ctx, ...args),
    create: (...args) => create(ctx, ...args),
    update: (...args) => update(ctx, ...args),
    remove: (...args) => remove(ctx, ...args),
    preview: (...args) => previewConfig(ctx, ...args),
    buildLink: (...args) => buildLink(ctx, ...args),
    ...profileService,
    ...mutations,
    serialize: (aggregate, options) => ctx.views.serializeView(aggregate, options),
    internalOf: (row) => internalOf(ctx, row),
    // 公开订阅输出（B6a）复用同一套内部聚合/视图/链接生成逻辑，不直接读旧 db。
    findInternalBySlug: (slug) => internalOf(ctx, ctx.repository.findRowBySlug(slug)),
    findInternalById: (id) => internalOf(ctx, ctx.repository.findRowById(id)),
    buildPublicProfileContent: (aggregate, options) =>
      ctx.content.buildProfileContent(aggregate, options),
    preparePublicProfileLinks: (config) => ctx.content.prepareLinks(config),
    findPublicResource: (id) => ctx.views.findResourceById(id),
    listPublicResourcesByKind: (kind) =>
      ctx.repository.listResourceRowsByKind(kind).map((row) => ctx.views.rowToResource(row)),
    isSubscriptionEnabled: (name) => ctx.repository.isSubscriptionEnabled(name),
    publicGateway: {
      ensureAggregateCollection: (...args) => ctx.gateway.ensureAggregateCollection(...args),
      aggregateCollectionName: (id) => ctx.gateway.aggregateCollectionName(id),
    },
    publicSubstore: {
      request: (pathname, options) => substore.request(pathname, options),
    },
    repository: ctx.repository,
    dispose() {},
  };
}
