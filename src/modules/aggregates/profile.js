import { buildProfileContent, ensureProfileSubscriptionLinks } from '../../profile.js';
import {
  diffAggregateVersions,
  listAggregateVersions,
  restoreAggregateVersion,
} from '../../aggregate-versions.js';
import { findAggregateById, serializeAggregate } from '../../aggregates.js';
import { getAdminUsername } from '../../auth.js';
import { HttpError } from '../../errors.js';

/*
 * D1 整包配置（profile）管理端 handler。
 *
 * 预览掩码 token，下载返回明文 YAML；下载响应头（Content-Disposition /
 * Cache-Control / Pragma / nosniff / Content-Length）与迁移前完全一致。
 * profile 版本读写全部留在 src/aggregate-versions.js。
 * 内容预览/下载与版本历史拆成两个工厂，避免单个工厂函数超出门禁上限。
 */
export function createAggregateProfileHandlers(deps) {
  return {
    ...createAggregateProfileContentHandlers(deps),
    ...createAggregateProfileVersionHandlers(deps),
  };
}

function createAggregateProfileContentHandlers({ sendJson, audit, publicBaseFor }) {
  async function handleProfilePreview(req, res, { params }) {
    const aggregate = requireProfileAggregate(params[0]);
    ensureProfileSubscriptionLinks(aggregate.config);
    const result = buildProfileContent(aggregate, {
      baseUrl: publicBaseFor(req),
      maskTokens: true,
      createLinks: true,
    });
    sendJson(res, 200, {
      kind: 'profile',
      content: result.content,
      contentType: 'text/yaml; charset=utf-8',
      stats: result.stats,
      skipped: result.skipped,
      warnings: result.warnings,
      tokensMasked: true,
    });
  }

  function handleProfileDownload(req, res, { params }) {
    const aggregate = requireProfileAggregate(params[0]);
    ensureProfileSubscriptionLinks(aggregate.config);
    const result = buildProfileContent(aggregate, {
      baseUrl: publicBaseFor(req),
      maskTokens: false,
      createLinks: true,
    });
    const body = result.content;
    const filename = `${aggregate.slug}.yaml`;
    res.writeHead(200, {
      'Content-Type': 'text/yaml; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
    audit(req, 'aggregate.profile_download', {
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      detail: profileAuditDetail(aggregate, result.stats),
    });
  }

  return { handleProfilePreview, handleProfileDownload };
}

function createAggregateProfileVersionHandlers({ sendJson, readJson, audit }) {
  function handleProfileVersions(req, res, { params, query }) {
    const result = listAggregateVersions(params[0], {
      page: query.get('page'),
      pageSize: query.get('pageSize'),
    });
    sendJson(res, 200, result);
  }

  function handleProfileVersionDiff(req, res, { params, query }) {
    const result = diffAggregateVersions(params[0], query.get('from'), query.get('to'));
    sendJson(res, 200, result);
  }

  async function handleProfileRestore(req, res, { params }) {
    const body = await readJson(req);
    const before = requireProfileAggregate(params[0]);
    const restored = restoreAggregateVersion(before.id, params[1], {
      actor: getAdminUsername(),
      revision: body.revision,
      force: Boolean(body.force),
    });
    ensureProfileSubscriptionLinks(restored.aggregate.config);
    audit(req, 'aggregate.profile_restore', {
      targetType: 'aggregate',
      targetId: restored.aggregate.id,
      targetName: restored.aggregate.name,
      detail: profileAuditDetail(
        restored.aggregate,
        { bytes: restored.version?.contentBytes || 0 },
        {
          versionNo: restored.restoredFromVersionNo,
          newVersionNo: restored.version?.versionNo ?? null,
        },
      ),
    });
    sendJson(res, 200, {
      aggregate: serializeAggregate(restored.aggregate),
      version: restored.version,
      restoredFromVersionNo: restored.restoredFromVersionNo,
    });
  }

  return { handleProfileVersions, handleProfileVersionDiff, handleProfileRestore };
}

function requireProfileAggregate(id) {
  const aggregate = findAggregateById(id);
  if (!aggregate) throw new HttpError(404, '聚合配置不存在');
  if (aggregate.kind !== 'profile') throw new HttpError(400, '该聚合不是整包配置');
  return aggregate;
}

function profileAuditDetail(aggregate, stats = null, extra = {}) {
  const config = aggregate.config || {};
  return {
    slug: aggregate.slug,
    subscriptions: Array.isArray(config.subscriptions) ? config.subscriptions.length : 0,
    rules: Array.isArray(config.rules) ? config.rules.length : 0,
    groups: Array.isArray(config.groups) ? config.groups.length : 0,
    bytes: Number(stats?.bytes) || 0,
    ...extra,
  };
}
