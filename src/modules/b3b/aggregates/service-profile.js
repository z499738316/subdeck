/* B3b aggregates profile 路由服务：预览/下载/prepare-links/版本。 */
import { HttpError } from '../../../infra/errors.js';
import { readPagination, paginationOf } from '../service.js';
import { readVersionRetention } from '../service.js';
import { safeDownloadName } from './links.js';

function parseOptionalInteger(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  throw new HttpError(422, '版本参数无效', { code: 'invalid_range' });
}

function requireProfile(aggregate) {
  if (aggregate.kind !== 'profile') {
    throw new HttpError(400, '该聚合不是整包配置', { code: 'validation_failed' });
  }
}

function profilePreview(ctx, id, baseUrl) {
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

function profileDownload(ctx, id, baseUrl) {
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

function prepareLinks(ctx, id) {
  const aggregate = ctx.requireInternal(id);
  if (aggregate.kind !== 'profile') {
    throw new HttpError(409, '只有整包配置支持 prepare-links', { code: 'conflict' });
  }
  return { ...ctx.content.prepareLinks(aggregate.config), aggregate };
}

function listProfileVersions(ctx, id, query) {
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

function diffProfileVersions(ctx, id, from, to) {
  const aggregate = ctx.requireInternal(id);
  requireProfile(aggregate);
  return ctx.versions.diff(aggregate, parseOptionalInteger(from), parseOptionalInteger(to));
}

function restoreProfileVersion(ctx, id, versionId, expectedRevision) {
  const aggregate = ctx.requireInternal(id);
  requireProfile(aggregate);
  const targetVersionId = parseOptionalInteger(versionId);
  if (!targetVersionId) throw new HttpError(422, '版本参数无效', { code: 'invalid_range' });
  const result = ctx.versions.restore(aggregate, targetVersionId, expectedRevision);
  if (result.conflict) return result;
  const updated = ctx.views.rowToAggregate(result.updated);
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
}) {
  const ctx = { db, repository, views, content, versions, requireInternal, accessKeys };
  return {
    profilePreview: (...args) => profilePreview(ctx, ...args),
    profileDownload: (...args) => profileDownload(ctx, ...args),
    prepareLinks: (...args) => prepareLinks(ctx, ...args),
    listProfileVersions: (...args) => listProfileVersions(ctx, ...args),
    diffProfileVersions: (...args) => diffProfileVersions(ctx, ...args),
    restoreProfileVersion: (...args) => restoreProfileVersion(ctx, ...args),
  };
}
