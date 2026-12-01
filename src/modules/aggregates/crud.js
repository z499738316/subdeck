import {
  aggregateSubscriptionNames,
  clearAggregateContentCache,
  deleteAggregate,
  findAggregateById,
  getAggregateContentCacheInfo,
  getAggregateFormats,
  insertAggregate,
  listAggregates,
  normalizeAggregateInput,
  previewAggregateConfig,
  serializeAggregate,
  updateAggregate,
} from '../../aggregates.js';
import {
  aggregateCollectionName,
  deleteAggregateCollection,
  ensureAggregateCollection,
} from '../../substore.js';
import { ensureProfileSubscriptionLinks } from '../../profile.js';
import { recordAggregateVersionSafe } from '../../aggregate-versions.js';
import { previewBookSourceHealthAggregate } from '../../book-source-checks.js';
import { getAdminUsername } from '../../auth.js';
import {
  aggregateCreateAudit,
  aggregateDeleteAudit,
  aggregateToggleAudit,
  aggregateUpdateAudit,
} from '../../audit-detail.js';
import { HttpError } from '../../errors.js';
import { isAggregateExpired } from '../../shared/aggregate-expiry.js';
import { enrichLegacyAggregateSubscriptions } from './helpers.js';

const EXPIRY_ENABLE_MESSAGE = '有效期已过，请先续期';

/** 创建时已过期：强制停用并给出可读 warning（R4）。 */
function applyCreateExpiry(value, warnings) {
  if (!isAggregateExpired(value.expiresAt)) return value;
  if (value.enabled) {
    warnings.push(EXPIRY_ENABLE_MESSAGE);
    return { ...value, enabled: false };
  }
  return value;
}

/**
 * 更新时：
 * - existing 已到期：续期也不自动恢复启用，强制停用并提示；
 * - 新到期时刻已过去：同样强制停用。
 */
function applyUpdateExpiry(existing, value, warnings) {
  if (!value.enabled) return value;
  if (isAggregateExpired(existing.expiresAt) || isAggregateExpired(value.expiresAt)) {
    warnings.push(EXPIRY_ENABLE_MESSAGE);
    return { ...value, enabled: false };
  }
  return value;
}

function assertCanEnable(existing) {
  if (isAggregateExpired(existing.expiresAt)) {
    throw new HttpError(400, EXPIRY_ENABLE_MESSAGE, { code: 'aggregate_expired' });
  }
}

/*
 * aggregates 管理端 CRUD handler。
 *
 * 持久化、Sub-Store 集合联动、profile 版本与书源健康告警都调用既有
 * src/*.js。配置校验失败统一 400 + errors/warnings/fieldErrors；
 * 公开链接冲突检查由 server.js 注入，保持资源/聚合互斥唯一实现。
 * 工厂按查询 / 创建 / 更新 / 启停与删除拆分，避免单个工厂函数超出门禁上限。
 */
export function createAggregateCrudHandlers(deps) {
  return {
    ...createAggregateQueryHandlers(deps),
    ...createAggregateCreateHandlers(deps),
    ...createAggregateUpdateHandlers(deps),
    ...createAggregateMutationHandlers(deps),
  };
}

function createAggregateQueryHandlers({ sendJson, readJson, publicBaseFor }) {
  async function handleListAggregates(req, res, { query } = {}) {
    const kind = String(query?.get?.('kind') || '').trim();
    let aggregates = await enrichLegacyAggregateSubscriptions(listAggregates());
    if (kind) aggregates = aggregates.filter((aggregate) => aggregate.kind === kind);
    sendJson(res, 200, {
      items: aggregates.map(serializeAggregate),
      formats: getAggregateFormats(),
    });
  }

  async function handleGetAggregate(req, res, { params }) {
    const aggregate = findAggregateById(params[0]);
    if (!aggregate) throw new HttpError(404, '聚合配置不存在');
    const [enriched] = await enrichLegacyAggregateSubscriptions([aggregate]);
    const payload = serializeAggregate(enriched);
    // 列表接口不附带（避免 N+1 与元数据扩大暴露）；详情按订阅聚合返回快照元数据。
    if (enriched.kind === 'substore') {
      payload.contentCache = getAggregateContentCacheInfo(enriched.id);
    }
    sendJson(res, 200, { aggregate: payload });
  }

  async function handlePreviewAggregate(req, res) {
    const body = await readJson(req);
    const result = await previewAggregateConfig(body, publicBaseFor(req));
    sendJson(res, 200, result);
  }

  return { handleListAggregates, handleGetAggregate, handlePreviewAggregate };
}

function createAggregateCreateHandlers({
  sendJson,
  readJson,
  audit,
  assertAggregateSlugAvailable,
}) {
  async function handleCreateAggregate(req, res) {
    const body = await readJson(req);
    const { errors, warnings, fieldErrors, value } = normalizeAggregateInput(body);
    if (errors.length) {
      throw new HttpError(400, errors[0], { errors, warnings, fieldErrors });
    }
    assertAggregateSlugAvailable(value.slug, value.kind, value.config?.ruleType);
    const safeValue = applyCreateExpiry(value, warnings);
    const created = insertAggregate(safeValue);
    const subscriptions = aggregateSubscriptionNames(created);
    if (created.kind === 'substore' && subscriptions.length) {
      try {
        await ensureAggregateCollection(aggregateCollectionName(created.id), subscriptions, {
          displayName: created.name,
        });
      } catch (err) {
        deleteAggregate(created.id);
        throw err;
      }
    }
    if (created.kind === 'profile') {
      ensureProfileSubscriptionLinks(created.config);
      const version = recordAggregateVersionSafe(created, {
        source: 'manual',
        actor: getAdminUsername(),
      });
      if (version.warning) warnings.push(version.warning);
    }
    if (created.kind === 'book_source' && created.config?.healthFilter === 'reachable') {
      const preview = previewBookSourceHealthAggregate(created.config);
      warnings.push(...preview.warnings);
    }
    audit(req, 'aggregate.create', {
      targetType: 'aggregate',
      targetId: created.id,
      targetName: created.name,
      detail: aggregateCreateAudit(created),
    });
    sendJson(res, 201, { aggregate: serializeAggregate(created), warnings });
  }

  return { handleCreateAggregate };
}

function createAggregateUpdateHandlers({
  sendJson,
  readJson,
  audit,
  assertAggregateSlugAvailable,
}) {
  async function handleUpdateAggregate(req, res, { params }) {
    const existing = findAggregateById(params[0]);
    if (!existing) throw new HttpError(404, '聚合配置不存在');

    const body = await readJson(req);
    assertAggregateRevision(body, existing);

    const { errors, warnings, fieldErrors, value } = normalizeAggregateInput(body, existing);
    if (errors.length) {
      throw new HttpError(400, errors[0], { errors, warnings, fieldErrors });
    }

    assertAggregateSlugAvailable(value.slug, value.kind, value.config?.ruleType, existing.id);

    const subscriptions = aggregateSubscriptionNames(value);
    if (value.kind === 'substore' && subscriptions.length) {
      await ensureAggregateCollection(aggregateCollectionName(existing.id), subscriptions, {
        displayName: value.name,
      });
    }

    const updated = updateAggregate(existing.id, applyUpdateExpiry(existing, value, warnings));
    if (updated.kind === 'profile') {
      ensureProfileSubscriptionLinks(updated.config);
      const version = recordAggregateVersionSafe(updated, {
        source: 'manual',
        actor: getAdminUsername(),
        previousConfig: existing.config,
      });
      if (version.warning) warnings.push(version.warning);
    }
    if (updated.kind === 'book_source' && updated.config?.healthFilter === 'reachable') {
      const preview = previewBookSourceHealthAggregate(updated.config);
      warnings.push(...preview.warnings);
    }
    audit(req, 'aggregate.update', {
      targetType: 'aggregate',
      targetId: updated.id,
      targetName: updated.name,
      detail: aggregateUpdateAudit(existing, updated),
    });
    sendJson(res, 200, { aggregate: serializeAggregate(updated), warnings });
  }

  return { handleUpdateAggregate };
}

function createAggregateMutationHandlers({ sendJson, readJson, audit }) {
  async function handleSetAggregateEnabled(req, res, { params }) {
    const existing = findAggregateById(params[0]);
    if (!existing) throw new HttpError(404, '聚合配置不存在');

    const body = await readJson(req);
    assertAggregateRevision(body, existing);

    const enabled = body.enabled === undefined ? !existing.enabled : Boolean(body.enabled);
    if (enabled) assertCanEnable(existing);
    const updated = updateAggregate(existing.id, { ...existing, enabled });
    audit(req, enabled ? 'aggregate.enable' : 'aggregate.disable', {
      targetType: 'aggregate',
      targetId: updated.id,
      targetName: updated.name,
      detail: aggregateToggleAudit(existing, updated),
    });
    sendJson(res, 200, { aggregate: serializeAggregate(updated) });
  }

  async function handleDeleteAggregate(req, res, { params }) {
    const existing = findAggregateById(params[0]);
    if (!existing) throw new HttpError(404, '聚合配置不存在');
    const internalCollection =
      existing.kind === 'substore' && aggregateSubscriptionNames(existing).length
        ? aggregateCollectionName(existing.id)
        : '';
    deleteAggregate(existing.id);
    if (internalCollection) {
      // Sub-Store 集合删除不阻塞响应；失败也不影响本地删除结果。
      void deleteAggregateCollection(internalCollection).catch(() => {});
    }
    audit(req, 'aggregate.delete', {
      targetType: 'aggregate',
      targetId: existing.id,
      targetName: existing.name,
      detail: aggregateDeleteAudit(existing),
    });
    sendJson(res, 200, { ok: true });
  }

  /** 手动清除该聚合全部格式的内容快照；幂等，0 行也写审计。 */
  async function handleClearAggregateContentCache(req, res, { params }) {
    const existing = findAggregateById(params[0]);
    if (!existing) throw new HttpError(404, '聚合配置不存在');
    if (existing.kind !== 'substore') {
      throw new HttpError(400, '只有订阅聚合支持内容快照');
    }
    const cleared = clearAggregateContentCache(existing.id);
    audit(req, 'aggregate.content_cache_clear', {
      targetType: 'aggregate',
      targetId: existing.id,
      targetName: existing.name,
      detail: { cleared },
    });
    sendJson(res, 200, { ok: true, cleared });
  }

  return { handleSetAggregateEnabled, handleDeleteAggregate, handleClearAggregateContentCache };
}

function assertAggregateRevision(body, existing) {
  const force = Boolean(body.force);
  if (body.revision !== undefined && Number(body.revision) !== existing.revision && !force) {
    throw new HttpError(409, '该聚合配置已在其他地方被修改', {
      aggregate: serializeAggregate(existing),
    });
  }
}
