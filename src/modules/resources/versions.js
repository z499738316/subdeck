import { applyResourceSync, findResourceById } from '../../db.js';
import { importResourceFromUrl } from '../../resource-import.js';
import { getAdminUsername } from '../../auth.js';
import {
  diffResourceVersions,
  listResourceVersions,
  recordVersionSafe,
  restoreResourceVersion,
} from '../../versions.js';
import { resourceRestoreAudit, resourceSyncAudit } from '../../audit-detail.js';
import { HttpError } from '../../errors.js';
import { serializeResource } from './helpers.js';

/*
 * resources 版本历史与来源同步 handler。
 *
 * 版本读写、同步应用、冲突判定全部留在 src/versions.js / src/db.js；
 * 本模块只做参数原样透传与响应编排。版本路由占位符是 ([^/]+)，非数字 id
 * 由服务层返回 400；不得在这里改成 Number 校验。
 * 版本查询与来源同步拆成两个工厂，避免单个工厂函数超出门禁上限。
 */
export function createResourceVersionHandlers(deps) {
  return {
    ...createResourceVersionQueryHandlers(deps),
    ...createResourceSyncHandlers(deps),
  };
}

function createResourceVersionQueryHandlers({ sendJson, readJson, audit }) {
  async function handleListResourceVersions(req, res, { params, query }) {
    const result = listResourceVersions(params[0], {
      page: query.get('page'),
      pageSize: query.get('pageSize'),
    });
    sendJson(res, 200, result);
  }

  async function handleDiffResourceVersions(req, res, { params, query }) {
    const result = diffResourceVersions(params[0], query.get('from'), query.get('to'));
    sendJson(res, 200, result);
  }

  async function handleRestoreResourceVersion(req, res, { params }) {
    const body = await readJson(req);
    const before = findResourceById(params[0]);
    const result = restoreResourceVersion(params[0], params[1], {
      revision: body.revision,
      actor: getAdminUsername(),
    });
    const resource = findResourceById(params[0]);
    audit(req, 'resource.restore', {
      targetType: 'resource',
      targetId: Number(params[0]),
      targetName: resource?.name || '',
      detail: resourceRestoreAudit(before, resource, { version: result.version }),
    });
    sendJson(res, 200, result);
  }

  return {
    handleListResourceVersions,
    handleDiffResourceVersions,
    handleRestoreResourceVersion,
  };
}

function createResourceSyncHandlers({ sendJson, readJson, audit }) {
  /** 手动「更新来源」按来源同步口径应用，不经过客户端伪造 source。 */
  async function handleSyncResource(req, res, { params }) {
    const existing = findResourceById(params[0]);
    if (!existing) throw new HttpError(404, '资源不存在', { code: 'resource_not_found' });
    if (!existing.sourceUrl) throw new HttpError(400, '该资源没有配置来源链接');
    const body = await readJson(req);
    assertSyncRevision(body, existing);
    const result = await importResourceFromUrl({
      url: existing.sourceUrl,
      kind: existing.kind,
      ruleType: existing.kind === 'rules' ? existing.ruleType : '',
    });
    const applied = applyResourceSync(existing.id, existing.revision, result.content);
    if (applied.skipped === 'deleted') {
      throw new HttpError(404, '资源不存在', { code: 'resource_not_found' });
    }
    if (applied.skipped === 'modified') {
      throw new HttpError(409, '该资源已在其他地方被修改，请刷新后重新操作', {
        code: 'revision_conflict',
      });
    }
    const updated = findResourceById(existing.id);
    let versionWarning = '';
    if (applied.changed) {
      const version = recordVersionSafe(updated, {
        source: 'sync',
        actor: 'system',
        previousResource: existing,
      });
      if (version.warning) versionWarning = version.warning;
      audit(req, 'resource.sync', {
        targetType: 'resource',
        targetId: existing.id,
        targetName: existing.name,
        detail: resourceSyncAudit(existing, updated, { version: version.version }),
      });
    }
    sendJson(res, 200, {
      resource: serializeResource(updated),
      changed: applied.changed,
      warnings: versionWarning ? [versionWarning] : [],
    });
  }

  return { handleSyncResource };
}

function assertSyncRevision(body, existing) {
  if (body.revision === undefined) return;
  const revision = Number(body.revision);
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new HttpError(400, '请求参数无效', { code: 'invalid_parameter' });
  }
  if (revision !== existing.revision) {
    throw new HttpError(409, '该资源已在其他地方被修改，请刷新后重新操作', {
      code: 'revision_conflict',
      resource: serializeResource(existing),
    });
  }
}
