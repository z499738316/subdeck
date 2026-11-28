import {
  deleteResource,
  findResourceById,
  findResourceRowById,
  insertResource,
  listResourceRows,
  rowToResource,
  updateResource,
} from '../../db.js';
import { allocateResourceSlug, normalizeResourceInput } from '../../resources.js';
import { decryptSecret, encryptSecret } from '../../infra/crypto.js';
import { getAdminUsername } from '../../auth.js';
import { getResourceAvailability } from '../../logs.js';
import { invalidateTvboxLiveChannels } from '../../tvbox-checks.js';
import { importResourceFromUrl } from '../../resource-import.js';
import { auditResources } from './resource-audit.js';
import { listResourceVersions, recordVersionSafe } from '../../versions.js';
import {
  resourceCreateAudit,
  resourceDeleteAudit,
  resourceDuplicateAudit,
  resourceImportAudit,
  resourceUpdateAudit,
} from '../../audit-detail.js';
import { HttpError } from '../../errors.js';
import { serializeResource } from './helpers.js';

/*
 * resources 管理端 CRUD handler。
 *
 * 只做参数解析与响应编排；持久化、版本、公开链接冲突检查都调用既有
 * src/*.js 服务。handler 顺序与错误文案、审计 detail 和迁移前逐字一致。
 * 工厂按查询 / 创建 / 更新 / 删除拆分，避免单个工厂函数超出门禁上限。
 */
export function createResourceCrudHandlers(deps) {
  return {
    ...createResourceQueryHandlers(deps),
    ...createResourceCreateHandlers(deps),
    ...createResourceUpdateHandlers(deps),
    ...createResourceDeleteHandlers(deps),
  };
}

function createResourceQueryHandlers({ sendJson, sendError }) {
  async function handleListResources(req, res) {
    const items = listResourceRows().map((row) => {
      const resource = rowToResource(row);
      return serializeResource(resource, { includeContent: false });
    });
    sendJson(res, 200, { items });
  }

  async function handleValidateResources(req, res) {
    const resources = listResourceRows().map((row) => rowToResource(row));
    sendJson(res, 200, auditResources(resources));
  }

  async function handleGetResource(req, res, { params }) {
    const resource = findResourceById(params[0]);
    if (!resource) throw new HttpError(404, '资源不存在');
    sendJson(res, 200, { resource: serializeResource(resource) });
  }

  async function handleResourceAvailability(req, res, { params, query }) {
    const resource = findResourceById(params[0]);
    if (!resource || resource.kind !== 'ai_model') {
      sendError(res, 404, 'AI 模型不存在');
      return;
    }
    sendJson(
      res,
      200,
      getResourceAvailability({
        resource,
        range: query?.get('range') || '24h',
        tzMinutes: query?.get('tz'),
        // 可选对外名（映射）过滤；空值表示全部模型，保持既有资源汇总口径。
        model: query?.get('model') || '',
      }),
    );
  }

  return {
    handleListResources,
    handleValidateResources,
    handleGetResource,
    handleResourceAvailability,
  };
}

function createResourceCreateHandlers({ sendJson, readJson, audit, assertResourceSlugAvailable }) {
  async function handleCreateResource(req, res) {
    const body = await readJson(req);
    const { errors, errorDetails, warnings, value } = normalizeResourceInput(body);
    throwIfNormalizedResourceInvalid(errors, errorDetails, warnings);
    if (value.ai?.apiKey) value.aiKeyCipher = encryptSecret(value.ai.apiKey);
    assertResourceSlugAvailable(value.slug, value.kind, value.ruleType);
    const created = insertResource(value);
    const version = recordVersionSafe(created, {
      source: body.origin === 'ai' ? 'ai' : 'manual',
      actor: getAdminUsername(),
    });
    const responseWarnings = version.warning ? [...warnings, version.warning] : warnings;
    audit(req, 'resource.create', {
      targetType: 'resource',
      targetId: created.id,
      targetName: created.name,
      detail: resourceCreateAudit(created, { version: version.version }),
    });
    sendJson(res, 201, { resource: serializeResource(created), warnings: responseWarnings });
  }

  async function handleImportResource(req, res) {
    const body = await readJson(req);
    const result = await importResourceFromUrl({
      url: body.url,
      kind: body.kind,
      ruleType: body.ruleType,
    });
    audit(req, 'resource.import', {
      targetType: 'resource',
      targetName: result.suggestedName || '',
      detail: resourceImportAudit(result, { sourceUrl: body.url }),
    });
    sendJson(res, 200, result);
  }

  return { handleCreateResource, handleImportResource };
}

function createResourceUpdateHandlers({ sendJson, readJson, audit, assertResourceSlugAvailable }) {
  async function handleUpdateResource(req, res, { params }) {
    const existing = findResourceById(params[0]);
    if (!existing) throw new HttpError(404, '资源不存在');

    const body = await readJson(req);
    assertResourceRevision(body, existing);

    const { errors, errorDetails, warnings, value } = normalizeResourceInput(body, existing);
    value.kind = existing.kind; // 类型创建后不可变更，避免公开路径错乱
    throwIfNormalizedResourceInvalid(errors, errorDetails, warnings);
    assertResourceSlugAvailable(value.slug, value.kind, value.ruleType, existing.id);

    const previousAiKeyCipher = applyAiKeyCipher(value, existing);
    const updated = updateResource(existing.id, value, {
      // 换了来源地址就清空旧同步记录，下一轮自动更新会立即拉取新地址。
      resetSourceSync: value.sourceUrl !== existing.sourceUrl,
    });
    // W2-D4：TVBox 内容或来源变化后，旧的直播频道缓存立即失效。
    if (
      existing.kind === 'tvbox_json' &&
      (updated.content !== existing.content || updated.sourceUrl !== existing.sourceUrl)
    ) {
      invalidateTvboxLiveChannels(existing.id);
    }
    /*
     * 只有客户端显式声明 origin=ai 才记 AI 来源；sync/restore 只能由服务端
     * 内部产生，客户端伪造时按普通手动保存处理。版本写入失败不回滚保存。
     */
    const version = recordVersionSafe(updated, {
      source: body.origin === 'ai' ? 'ai' : 'manual',
      actor: getAdminUsername(),
      previousResource: existing,
    });
    const responseWarnings = version.warning ? [...warnings, version.warning] : warnings;
    audit(req, 'resource.update', {
      targetType: 'resource',
      targetId: updated.id,
      targetName: updated.name,
      detail: resourceUpdateAudit(existing, updated, {
        version: version.version,
        aiKeyStatus: resolveAiKeyStatus(value, previousAiKeyCipher),
        aiKeyChanged: Boolean(value.ai?.clearKey || value.ai?.apiKey),
      }),
    });
    sendJson(res, 200, { resource: serializeResource(updated), warnings: responseWarnings });
  }

  return { handleUpdateResource };
}

function createResourceDeleteHandlers({ sendJson, audit }) {
  async function handleDeleteResource(req, res, { params }) {
    const existing = findResourceById(params[0]);
    if (!existing) throw new HttpError(404, '资源不存在');
    const versionMeta = collectResourceDeleteVersionMeta(existing);
    deleteResource(existing.id);
    if (existing.kind === 'tvbox_json') invalidateTvboxLiveChannels(existing.id);
    audit(req, 'resource.delete', {
      targetType: 'resource',
      targetId: existing.id,
      targetName: existing.name,
      detail: resourceDeleteAudit(existing, { versionMeta }),
    });
    sendJson(res, 200, { ok: true });
  }

  async function handleDuplicateResource(req, res, { params }) {
    const existing = findResourceById(params[0]);
    if (!existing) throw new HttpError(404, '资源不存在');
    const existingRow = findResourceRowById(existing.id);
    // 复制也是新建对象：随机 slug（前缀随 kind/ruleType），不再叠加 -copy/-2。
    const copy = {
      ...existing,
      slug: allocateResourceSlug({
        kind: existing.kind,
        ruleType: existing.ruleType,
      }),
      name: `${existing.name} 副本`,
      // 资源不再有访问密钥：复制不继承旧 token。
      accessToken: '',
      aiKeyCipher: existingRow?.ai_key || '',
    };
    const created = insertResource(copy);
    const version = recordVersionSafe(created, { source: 'manual', actor: getAdminUsername() });
    audit(req, 'resource.duplicate', {
      targetType: 'resource',
      targetId: created.id,
      targetName: created.name,
      detail: resourceDuplicateAudit(created, existing, { version: version.version }),
    });
    sendJson(res, 201, { resource: serializeResource(created) });
  }

  return { handleDeleteResource, handleDuplicateResource };
}

/* 创建/更新共用 400 参数错误的 envelope，保持与迁移前逐字一致。 */
function throwIfNormalizedResourceInvalid(errors, errorDetails, warnings) {
  if (!errors.length) return;
  const first = errorDetails && errorDetails.length ? errorDetails[0] : null;
  throw new HttpError(400, errors[0], {
    errors,
    warnings,
    ...(errorDetails && errorDetails.length ? { errorDetails } : {}),
    ...(first ? { field: first.field, index: first.index, length: first.length } : {}),
  });
}

function assertResourceRevision(body, existing) {
  const force = Boolean(body.force);
  if (body.revision !== undefined && Number(body.revision) !== existing.revision && !force) {
    throw new HttpError(409, '该资源已在其他地方被修改', {
      resource: serializeResource(existing),
    });
  }
}

/*
 * AI Key 只在客户端提交 apiKey 时重新加密；clearKey 清空；否则沿用旧密文。
 * 返回旧密文供 update 审计判断 set / updated / cleared；不记录任何 Key 值。
 */
function applyAiKeyCipher(value, existing) {
  if (!value.ai) return '';
  const existingRow = findResourceRowById(existing.id);
  const previousAiKeyCipher = existingRow?.ai_key || '';
  if (value.ai.clearKey) {
    value.aiKeyCipher = '';
    value.aiKeyChanged = true;
  } else if (value.ai.apiKey) {
    value.aiKeyCipher = encryptSecret(value.ai.apiKey);
    // 1a：只有显式提交密钥时才同步有序列表，避免旧密文被重新插回。
    value.aiKeyChanged = true;
  } else {
    value.aiKeyCipher = previousAiKeyCipher;
    // 普通保存不把旧密文重新同步进有序列表（用户可能已删除该行）。
    value.aiKeyChanged = false;
  }
  return previousAiKeyCipher;
}

function resolveAiKeyStatus(value, previousAiKeyCipher) {
  if (value.ai?.clearKey) return previousAiKeyCipher ? 'cleared' : '';
  if (value.ai?.apiKey) {
    const oldKey = previousAiKeyCipher ? decryptSecret(previousAiKeyCipher) || '' : '';
    if (!oldKey) return 'set';
    return oldKey === value.ai.apiKey ? '' : 'updated';
  }
  return '';
}

/* 删除审计的版本摘要：取不到版本时回退内容字节数，失败不影响删除。 */
function collectResourceDeleteVersionMeta(existing) {
  if (existing.kind === 'ai_model') return null;
  try {
    const versions = listResourceVersions(existing.id, { page: 1, pageSize: 1 });
    const latest = versions.items?.[0] || null;
    if (!versions.currentVersionNo) return null;
    return {
      versionNo: versions.currentVersionNo,
      contentBytes: latest?.contentBytes ?? Buffer.byteLength(existing.content || '', 'utf8'),
      contentHash: latest?.contentHash || '',
    };
  } catch {
    return {
      contentBytes: Buffer.byteLength(existing.content || '', 'utf8'),
    };
  }
}
