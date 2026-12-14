/* B3b aggregates profile 路由服务：预览/下载/prepare-links/版本。 */
import { HttpError } from '../../../infra/errors.js';
import { readPagination, paginationOf } from '../service.js';
import { readVersionRetention } from '../service.js';
import { safeDownloadName } from './links.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { AggregateRow } from './repository.js';
import type { InternalAggregate } from './views.js';
import type { ProfileContentResult } from '../../profile/content/core.js';

interface ProfileServiceRepository {
  findRowById(id: unknown): AggregateRow | null;
}

interface ProfileServiceViews {
  rowToAggregate(row: AggregateRow | null): InternalAggregate | null;
  serializeView(aggregate: InternalAggregate | null, options?: { detail?: boolean }): unknown;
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
  diff(aggregate: InternalAggregate, from: unknown, to: unknown): unknown;
  restore(
    aggregate: InternalAggregate,
    versionId: number,
    expectedRevision: unknown,
  ): { conflict?: boolean; updated?: AggregateRow | null; versionNo?: number };
  recordSafe(
    aggregate: InternalAggregate,
    options: unknown,
  ): { version?: unknown; warning?: string };
}

interface ProfileContentApi {
  linksPrepared(config: { subscriptions?: unknown } | null | undefined): boolean;
  buildProfileContent(
    aggregate: InternalAggregate,
    options: { baseUrl?: unknown; maskTokens?: boolean; createLinks?: boolean },
  ): ProfileContentResult;
  missingLinks(config: { subscriptions?: unknown } | null | undefined): string[];
  prepareLinks(config: { subscriptions?: unknown } | null | undefined): {
    created: number;
    links: unknown[];
  };
}

interface ProfileAccessKeys {
  defaultSecret(aggregateId: unknown): string;
}

interface ProfileServiceContext {
  db: PlatformDatabase;
  repository: ProfileServiceRepository;
  views: ProfileServiceViews;
  content: ProfileContentApi;
  versions: ProfileVersionApi;
  requireInternal: (id: unknown) => InternalAggregate;
  accessKeys: ProfileAccessKeys;
}

interface ProfileServiceDeps {
  db: PlatformDatabase;
  repository: ProfileServiceRepository;
  views: ProfileServiceViews;
  content: ProfileContentApi;
  versions: ProfileVersionApi;
  requireInternal: (id: unknown) => InternalAggregate;
  accessKeys: ProfileAccessKeys;
}

function parseOptionalInteger(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  throw new HttpError(422, '版本参数无效', { code: 'invalid_range' });
}

function requireProfile(aggregate: InternalAggregate): void {
  if (aggregate.kind !== 'profile') {
    throw new HttpError(400, '该聚合不是整包配置', { code: 'validation_failed' });
  }
}

function profilePreview(ctx: ProfileServiceContext, id: unknown, baseUrl: unknown) {
  const aggregate = ctx.requireInternal(id);
  requireProfile(aggregate);
  const linksPrepared = ctx.content.linksPrepared(aggregate.config);
  const result = ctx.content.buildProfileContent(aggregate, {
    baseUrl,
    maskTokens: true,
    createLinks: false,
  });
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

function profileDownload(ctx: ProfileServiceContext, id: unknown, baseUrl: unknown) {
  const aggregate = ctx.requireInternal(id);
  requireProfile(aggregate);
  const missing = ctx.content.missingLinks(aggregate.config);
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
    },
  );
  return {
    content: result.content,
    filename: `${safeDownloadName(aggregate.slug)}.yaml`,
    aggregate,
  };
}

function prepareLinks(ctx: ProfileServiceContext, id: unknown) {
  const aggregate = ctx.requireInternal(id);
  if (aggregate.kind !== 'profile') {
    throw new HttpError(409, '只有整包配置支持 prepare-links', { code: 'conflict' });
  }
  return { ...ctx.content.prepareLinks(aggregate.config), aggregate };
}

function listProfileVersions(
  ctx: ProfileServiceContext,
  id: unknown,
  query: { page?: unknown; pageSize?: unknown },
) {
  const aggregate = ctx.requireInternal(id);
  requireProfile(aggregate);
  const { page, pageSize } = readPagination(query);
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

function diffProfileVersions(ctx: ProfileServiceContext, id: unknown, from: unknown, to: unknown) {
  const aggregate = ctx.requireInternal(id);
  requireProfile(aggregate);
  return ctx.versions.diff(aggregate, parseOptionalInteger(from), parseOptionalInteger(to));
}

function restoreProfileVersion(
  ctx: ProfileServiceContext,
  id: unknown,
  versionId: unknown,
  expectedRevision: unknown,
) {
  const aggregate = ctx.requireInternal(id);
  requireProfile(aggregate);
  const targetVersionId = parseOptionalInteger(versionId);
  if (!targetVersionId) throw new HttpError(422, '版本参数无效', { code: 'invalid_range' });
  const result = ctx.versions.restore(aggregate, targetVersionId, expectedRevision);
  if (result.conflict) return result;
  const updated = ctx.views.rowToAggregate(result.updated ?? null);
  // 恢复成功即目标行存在；缺行属数据库异常，与 base 读空行抛 TypeError 同走 5xx。
  if (!updated) throw new TypeError('聚合配置不存在');
  ctx.content.prepareLinks(updated.config);
  const recorded = ctx.versions.recordSafe(updated, {
    source: 'restore',
    actor: 'admin',
    previousConfig: aggregate.config,
    restoredFromVersionNo: result.versionNo,
  });
  return {
    aggregate: ctx.views.serializeView(updated, { detail: true }),
    version: recorded.version || null,
    restoredFromVersionNo: result.versionNo,
    revision: updated.revision,
    audit: { versionNo: result.versionNo, restoredFromVersionNo: result.versionNo },
  };
}

export function createAggregateProfileService({
  db,
  repository,
  views,
  content,
  versions,
  requireInternal,
  accessKeys,
}: ProfileServiceDeps) {
  const ctx: ProfileServiceContext = {
    db,
    repository,
    views,
    content,
    versions,
    requireInternal,
    accessKeys,
  };
  return {
    profilePreview: (...args: [id: unknown, baseUrl: unknown]) => profilePreview(ctx, ...args),
    profileDownload: (...args: [id: unknown, baseUrl: unknown]) => profileDownload(ctx, ...args),
    prepareLinks: (...args: [id: unknown]) => prepareLinks(ctx, ...args),
    listProfileVersions: (...args: [id: unknown, query: { page?: unknown; pageSize?: unknown }]) =>
      listProfileVersions(ctx, ...args),
    diffProfileVersions: (...args: [id: unknown, from: unknown, to: unknown]) =>
      diffProfileVersions(ctx, ...args),
    restoreProfileVersion: (
      ...args: [id: unknown, versionId: unknown, expectedRevision: unknown]
    ) => restoreProfileVersion(ctx, ...args),
  };
}
