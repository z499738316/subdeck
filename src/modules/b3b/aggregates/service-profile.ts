/* B3b aggregates profile/版本路由服务：预览/下载/prepare-links 与统一版本服务。 */
import { HttpError } from '../../../infra/errors.js';
import { readPagination, paginationOf } from '../service.js';
import { readVersionRetention } from '../service.js';
import { safeDownloadName } from './links.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { AggregateRow } from './repository.js';
import type { InternalAggregate } from './views.js';
import type { ProfileContentResult } from '../../profile/content/core.js';
import { createAggregateMutationService } from './service-mutations.js';
import type { AggregateRuntimeContext } from './service.js';
import type { SnapshotAggregate } from './version-content.js';

interface ProfileServiceRepository {
  findRowById(id: unknown): AggregateRow | null;
}

interface ProfileServiceViews {
  rowToAggregate(row: AggregateRow | null): InternalAggregate | null;
  serializeView(aggregate: InternalAggregate | null, options?: { detail?: boolean }): unknown;
}

interface RestoreOutcome {
  conflict?: boolean;
  currentRevision?: number;
  updatedRow?: AggregateRow | null;
  version?: { versionNo?: unknown } | null;
  versionNo?: number;
  targetVersionNo?: number;
}

interface VersionRecordOptionsLike {
  source?: string;
  actor?: string;
  previousAggregate?: SnapshotAggregate | null;
  previousSnapshot?: unknown;
  restoredFromVersionNo?: unknown;
}

interface ProfileVersionApi {
  AGGREGATE_VERSION_NOTE: string;
  list(
    aggregate: InternalAggregate,
    options: { page: number; pageSize: number },
  ): {
    items: unknown[];
    total: number;
    currentVersionId: unknown;
    currentVersionNo: unknown;
  };
  get(aggregate: InternalAggregate, versionId: unknown): unknown;
  diff(aggregate: InternalAggregate, from: number | null, to: number | null): unknown;
  restore(
    aggregate: InternalAggregate,
    versionId: number,
    expectedRevision: unknown,
  ): RestoreOutcome;
  recordSafe(
    aggregate: InternalAggregate,
    options: VersionRecordOptionsLike,
  ): { version?: unknown; warning?: string };
}

interface ProfileContentApi {
  configuredSubscriptionNames(config: { subscriptions?: unknown } | null | undefined): string[];
  linksPrepared(
    config: { subscriptions?: unknown } | null | undefined,
    existing?: Set<string> | null,
  ): boolean;
  buildProfileContent(
    aggregate: InternalAggregate,
    options: {
      baseUrl?: unknown;
      maskTokens?: boolean;
      createLinks?: boolean;
      existingSubscriptions?: Set<string> | null;
      allowSoftSkipped?: boolean;
    },
  ): ProfileContentResult;
  missingLinks(
    config: { subscriptions?: unknown } | null | undefined,
    existing?: Set<string> | null,
  ): string[];
  prepareLinks(
    config: { subscriptions?: unknown } | null | undefined,
    existing?: Set<string> | null,
  ): {
    created: number;
    links: unknown[];
    warnings: string[];
  };
}

interface ProfileAccessKeys {
  defaultSecret(aggregateId: unknown): string;
}

export type RestoreStepStatus = 'ok' | 'skipped' | 'failed';

export interface AggregateRestoreConsistency {
  contentCacheCleared: number;
  tvboxCacheCleared: number;
  profileRelink: RestoreStepStatus;
  subscriptionReconcile: RestoreStepStatus;
  substoreSync: RestoreStepStatus;
  warnings: string[];
}

export const DEFAULT_RESTORE_STEP_TIMEOUT_MS = 5_000;

interface ProfileServiceContext {
  db: PlatformDatabase;
  repository: ProfileServiceRepository;
  views: ProfileServiceViews;
  content: ProfileContentApi;
  versions: ProfileVersionApi;
  requireInternal: (id: unknown) => InternalAggregate;
  accessKeys: ProfileAccessKeys;
  resolveExistingSubscriptions: (names: string[]) => Promise<Set<string>>;
  reconcileSubscriptions?: (() => Promise<unknown>) | null;
  syncSubstore?: ((aggregate: InternalAggregate) => Promise<void>) | null;
  restoreStepTimeoutMs: number;
}

interface ProfileServiceDeps extends Omit<ProfileServiceContext, 'db' | 'restoreStepTimeoutMs'> {
  db: PlatformDatabase;
  restoreStepTimeoutMs?: number;
}

function parseOptionalInteger(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  throw new HttpError(422, '版本参数无效', { code: 'invalid_range' });
}

function parseVersionRange(value: unknown): number | null {
  const parsed = parseOptionalInteger(value);
  if (parsed !== null && parsed < 1) {
    throw new HttpError(422, '版本参数无效', { code: 'invalid_range' });
  }
  return parsed;
}

function parseRequiredVersionId(value: unknown): number {
  const parsed = parseOptionalInteger(value);
  if (parsed === null || parsed < 1) {
    throw new HttpError(422, '版本参数无效', { code: 'invalid_range' });
  }
  return parsed;
}

function requireProfile(aggregate: InternalAggregate): void {
  if (aggregate.kind !== 'profile') {
    throw new HttpError(400, '该聚合不是整包配置', { code: 'validation_failed' });
  }
}

async function profilePreview(ctx: ProfileServiceContext, id: unknown, baseUrl: unknown) {
  const aggregate = ctx.requireInternal(id);
  requireProfile(aggregate);
  const names = ctx.content.configuredSubscriptionNames(aggregate.config);
  const existing = await ctx.resolveExistingSubscriptions(names);
  const linksPrepared = ctx.content.linksPrepared(aggregate.config, existing);
  const accessToken = ctx.accessKeys.defaultSecret(aggregate.id);
  const result = ctx.content.buildProfileContent(
    { ...aggregate, accessToken },
    {
      baseUrl,
      maskTokens: true,
      createLinks: false,
      existingSubscriptions: existing,
      allowSoftSkipped: true,
    },
  );
  return {
    kind: 'profile',
    content: result.content,
    contentType: 'text/yaml; charset=utf-8',
    stats: result.stats,
    skipped: result.skipped,
    warnings: [
      ...result.warnings,
      ...(linksPrepared ? [] : ['link_not_prepared：部分订阅链接尚未创建，请先执行 prepare-links']),
    ],
    tokensMasked: true,
    linksPrepared,
  };
}

async function profileDownload(ctx: ProfileServiceContext, id: unknown, baseUrl: unknown) {
  const aggregate = ctx.requireInternal(id);
  requireProfile(aggregate);
  const names = ctx.content.configuredSubscriptionNames(aggregate.config);
  const existing = await ctx.resolveExistingSubscriptions(names);
  const missing = ctx.content.missingLinks(aggregate.config, existing);
  if (missing.length) {
    throw new HttpError(409, '部分订阅链接尚未创建，请先执行 prepare-links', {
      code: 'links_not_prepared',
      details: { missing },
    });
  }
  const accessToken = ctx.accessKeys.defaultSecret(aggregate.id);
  if (!accessToken) {
    throw new HttpError(409, '该聚合缺少启用访问密钥', { code: 'access_token_required' });
  }
  const result = ctx.content.buildProfileContent(
    { ...aggregate, accessToken },
    {
      baseUrl,
      maskTokens: false,
      createLinks: false,
      existingSubscriptions: existing,
    },
  );
  return {
    content: result.content,
    filename: `${safeDownloadName(aggregate.slug)}.yaml`,
    aggregate,
  };
}

async function prepareLinks(ctx: ProfileServiceContext, id: unknown) {
  const aggregate = ctx.requireInternal(id);
  if (aggregate.kind !== 'profile') {
    throw new HttpError(409, '只有整包配置支持 prepare-links', { code: 'conflict' });
  }
  const names = ctx.content.configuredSubscriptionNames(aggregate.config);
  const existing = await ctx.resolveExistingSubscriptions(names);
  return { ...ctx.content.prepareLinks(aggregate.config, existing), aggregate };
}

function versionPagination(query: { page?: unknown; pageSize?: unknown }) {
  const raw = query?.pageSize;
  const pageSize = raw === undefined || raw === null || raw === '' ? 20 : raw;
  return readPagination({ page: query?.page, pageSize });
}

function listAggregateVersions(
  ctx: ProfileServiceContext,
  id: unknown,
  query: { page?: unknown; pageSize?: unknown },
) {
  const aggregate = ctx.requireInternal(id);
  const { page, pageSize } = versionPagination(query);
  const result = ctx.versions.list(aggregate, { page, pageSize });
  return {
    items: result.items,
    pagination: paginationOf({ page, pageSize, total: result.total }),
    meta: {
      currentVersionId: result.currentVersionId,
      currentVersionNo: result.currentVersionNo,
      retention: readVersionRetention(ctx.db),
      note: ctx.versions.AGGREGATE_VERSION_NOTE,
    },
  };
}

function getAggregateVersion(ctx: ProfileServiceContext, id: unknown, versionId: unknown) {
  const aggregate = ctx.requireInternal(id);
  return ctx.versions.get(aggregate, parseRequiredVersionId(versionId));
}

function diffAggregateVersions(
  ctx: ProfileServiceContext,
  id: unknown,
  from: unknown,
  to: unknown,
) {
  const aggregate = ctx.requireInternal(id);
  return ctx.versions.diff(aggregate, parseVersionRange(from), parseVersionRange(to));
}

async function withStepTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('restore_step_timeout')), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runRestoreStep(
  fn: () => Promise<unknown>,
  timeoutMs: number,
): Promise<RestoreStepStatus> {
  try {
    await withStepTimeout(Promise.resolve().then(fn), timeoutMs);
    return 'ok';
  } catch {
    return 'failed';
  }
}

async function clearRestoreCaches(
  ctx: ProfileServiceContext,
  aggregateId: number,
  warnings: string[],
): Promise<{ contentCacheCleared: number; tvboxCacheCleared: number }> {
  let contentCacheCleared = 0;
  let tvboxCacheCleared = 0;
  try {
    const result = ctx.db
      .prepare('DELETE FROM subscription_content_cache WHERE aggregate_id = ?')
      .run(aggregateId);
    contentCacheCleared = Number(result.changes) || 0;
  } catch {
    warnings.push('订阅缓存清理失败');
  }
  try {
    const result = ctx.db
      .prepare('DELETE FROM aggregate_tvbox_cache WHERE aggregate_id = ?')
      .run(aggregateId);
    tvboxCacheCleared = Number(result.changes) || 0;
  } catch {
    warnings.push('TVBox 缓存清理失败');
  }
  return { contentCacheCleared, tvboxCacheCleared };
}

async function finishRestore(
  ctx: ProfileServiceContext,
  updated: InternalAggregate,
): Promise<AggregateRestoreConsistency> {
  const warnings: string[] = [];
  const cleared = await clearRestoreCaches(ctx, Number(updated.id), warnings);
  let profileRelink: RestoreStepStatus = 'skipped';
  let subscriptionReconcile: RestoreStepStatus = 'skipped';
  let substoreSync: RestoreStepStatus = 'skipped';
  if (updated.kind === 'profile') {
    profileRelink = await runRestoreStep(async () => {
      const names = ctx.content.configuredSubscriptionNames(updated.config);
      const existing = await ctx.resolveExistingSubscriptions(names);
      ctx.content.prepareLinks(updated.config, existing);
    }, ctx.restoreStepTimeoutMs);
    if (profileRelink === 'failed') warnings.push('整包配置链接重建失败');
    if (ctx.reconcileSubscriptions) {
      const reconcile = ctx.reconcileSubscriptions;
      subscriptionReconcile = await runRestoreStep(() => reconcile(), ctx.restoreStepTimeoutMs);
      if (subscriptionReconcile === 'failed') warnings.push('订阅对账失败');
    }
  } else if (updated.kind === 'substore' && typeof ctx.syncSubstore === 'function') {
    const sync = ctx.syncSubstore;
    substoreSync = await runRestoreStep(() => sync(updated), ctx.restoreStepTimeoutMs);
    if (substoreSync === 'failed') warnings.push('Sub-Store 同步失败');
  }
  return {
    contentCacheCleared: cleared.contentCacheCleared,
    tvboxCacheCleared: cleared.tvboxCacheCleared,
    profileRelink,
    subscriptionReconcile,
    substoreSync,
    warnings,
  };
}

async function restoreAggregateVersion(
  ctx: ProfileServiceContext,
  id: unknown,
  versionId: unknown,
  expectedRevision: unknown,
) {
  const aggregate = ctx.requireInternal(id);
  const targetId = parseRequiredVersionId(versionId);
  const result = ctx.versions.restore(aggregate, targetId, expectedRevision);
  if (result.conflict) return result;
  const updated = ctx.views.rowToAggregate(result.updatedRow ?? null);
  if (!updated) throw new TypeError('聚合配置不存在');
  const consistency = await finishRestore(ctx, updated);
  return {
    aggregate: ctx.views.serializeView(updated, { detail: true }),
    version: result.version || null,
    restoredFromVersionNo: result.targetVersionNo,
    revision: updated.revision,
    audit: {
      kind: updated.kind,
      versionNo: result.versionNo ?? result.version?.versionNo ?? null,
      restoredFromVersionNo: result.targetVersionNo,
    },
    consistency,
  };
}

export async function resolveExistingSubscriptionNames(
  deps: {
    repository: {
      listLocalSubscriptionNames(): string[];
      listPendingCleanupNames(): string[];
    };
    substore: {
      configured: boolean;
      subscriptionNames(): Promise<Set<string>>;
    };
  },
  names: string[],
): Promise<Set<string>> {
  const local = new Set(deps.repository.listLocalSubscriptionNames());
  const pending = new Set(deps.repository.listPendingCleanupNames());
  let engine: Set<string> | null = null;
  if (deps.substore.configured) {
    try {
      engine = await deps.substore.subscriptionNames();
    } catch {
      engine = null;
    }
  }
  // 引擎可达时以引擎订阅名为准；仅未配置或调用失败时回退本地显式记录（排除待删）。
  const source = engine ?? local;
  const result = new Set<string>();
  for (const name of names) {
    if (pending.has(name)) continue;
    if (source.has(name)) result.add(name);
  }
  return result;
}

export function appendPublicLinkDisabledWarning(
  updated: InternalAggregate,
  accessToken: unknown,
  warnings: string[],
): void {
  const clearedToken = accessToken === null || accessToken === '';
  if (
    !updated.accessToken &&
    clearedToken &&
    (updated.kind === 'profile' || updated.kind === 'ai')
  ) {
    warnings.push('public_link_disabled：公开链接将不可用，请重新设置访问密钥');
  }
}

/** 保存成功后统一生成版本：profile 先准备隐藏链接，其余类型直接记录快照版本。 */
export async function prepareUpdatedProfileVersion(args: {
  content: Pick<ProfileContentApi, 'configuredSubscriptionNames' | 'prepareLinks'>;
  versions: Pick<ProfileVersionApi, 'recordSafe'>;
  resolveExistingSubscriptions: (names: string[]) => Promise<Set<string>>;
  existing: InternalAggregate;
  updated: InternalAggregate;
  warnings: string[];
}): Promise<void> {
  const { content, versions, resolveExistingSubscriptions, existing, updated, warnings } = args;
  if (updated.kind === 'profile') {
    const names = content.configuredSubscriptionNames(updated.config);
    const existingNames = await resolveExistingSubscriptions(names);
    const prepared = content.prepareLinks(updated.config, existingNames);
    warnings.push(...prepared.warnings);
  }
  const version = versions.recordSafe(updated, {
    source: 'manual',
    actor: 'admin',
    previousAggregate: existing,
  });
  if (version.warning) warnings.push(version.warning);
}

export function createAggregateProfileService({
  db,
  repository,
  views,
  content,
  versions,
  requireInternal,
  accessKeys,
  resolveExistingSubscriptions,
  reconcileSubscriptions = null,
  syncSubstore = null,
  restoreStepTimeoutMs = DEFAULT_RESTORE_STEP_TIMEOUT_MS,
}: ProfileServiceDeps) {
  const ctx: ProfileServiceContext = {
    db,
    repository,
    views,
    content,
    versions,
    requireInternal,
    accessKeys,
    resolveExistingSubscriptions,
    reconcileSubscriptions,
    syncSubstore,
    restoreStepTimeoutMs,
  };
  return {
    profilePreview: (...args: [id: unknown, baseUrl: unknown]) => profilePreview(ctx, ...args),
    profileDownload: (...args: [id: unknown, baseUrl: unknown]) => profileDownload(ctx, ...args),
    prepareLinks: (...args: [id: unknown]) => prepareLinks(ctx, ...args),
    listAggregateVersions: (
      ...args: [id: unknown, query: { page?: unknown; pageSize?: unknown }]
    ) => listAggregateVersions(ctx, ...args),
    getAggregateVersion: (...args: [id: unknown, versionId: unknown]) =>
      getAggregateVersion(ctx, ...args),
    diffAggregateVersions: (...args: [id: unknown, from: unknown, to: unknown]) =>
      diffAggregateVersions(ctx, ...args),
    restoreAggregateVersion: (
      ...args: [id: unknown, versionId: unknown, expectedRevision: unknown]
    ) => restoreAggregateVersion(ctx, ...args),
  };
}

export function createAggregateChildServices({
  db,
  ctx,
  clock,
  syncSubstore = null,
  restoreStepTimeoutMs,
}: {
  db: PlatformDatabase;
  ctx: AggregateRuntimeContext;
  clock: () => number;
  syncSubstore?: ((aggregate: InternalAggregate) => Promise<void>) | null;
  restoreStepTimeoutMs?: number;
}) {
  const mutations = createAggregateMutationService({
    db,
    repository: ctx.repository,
    views: ctx.views,
    clock,
    requireInternal: ctx.requireInternal,
  });
  const profileService = createAggregateProfileService({
    db,
    repository: ctx.repository,
    views: ctx.views,
    content: ctx.content,
    versions: ctx.versions,
    requireInternal: ctx.requireInternal,
    accessKeys: ctx.accessKeys,
    resolveExistingSubscriptions: ctx.resolveExistingSubscriptions,
    reconcileSubscriptions: ctx.reconcileSubscriptions,
    syncSubstore,
    ...(restoreStepTimeoutMs === undefined ? {} : { restoreStepTimeoutMs }),
  });
  return { profileService, mutations };
}
