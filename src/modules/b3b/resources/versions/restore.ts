/*
 * 资源版本恢复域（S4-14 自 src/versions.js 原样移出）。
 * CAS、no_change、事务、错误映射和提交后清理顺序不变；共享 helper 由根门面窄接线注入。
 */
import { HttpError } from '../../../../infra/errors.js';
import {
  aiBillingUnitCompatible,
  aiDefaultBillingUnit,
  aiDefaultBillingUnitSize,
  aiEndpointProtocol,
  normalizeAiAuthMode,
  normalizeAiBillingUnit,
  normalizeAiModelType,
} from '../../../../shared/ai/protocol/index.js';
import {
  aiFallbackEndpointsForType,
  aiModelMirror,
  aiModelMirrorEndpoints,
  normalizeAiModelEndpoints,
  normalizeAiModelEntry,
} from '../../../../shared/ai/models.js';
import type { PlatformDatabase } from '../../../../types/db.js';
import type { AiModelEntry, AiRowPricing } from '../../../../types/ai.js';
import type { ResourceRow } from '../repository.js';
import type { AiView, ResourceView } from '../view.js';
import type { BuildVersionRowInput, VersionMeta, VersionRow } from '../versions.js';
import type { AiPayloadFlags, PayloadAi, VersionPayload, VersionResource } from './payload.js';
import { referencingAggregateIdsForResource } from '../../resource-references.js';

type VersionInsertRow = {
  resource_id: number;
  version_no: number;
  created_at: string;
  actor: string;
  source: string;
  content_bytes: number;
  content_hash: string;
  summary: string;
  restored_from_version_no: number | null;
  payload_version: number;
  ai_flags: string | null;
  payload_encrypted: string;
};

/** 恢复依赖：db 与根门面窄接线注入的共享 helper（运行期契约不变）。 */
export type RestoreDeps = {
  db: PlatformDatabase;
  findResourceRowById: (id: unknown) => ResourceRow | null;
  rowToResource: (row: ResourceRow) => ResourceView;
  requireResource: (id: unknown) => ResourceView;
  parsePositiveInt: (value: unknown, fallback?: number | null) => number | null;
  versionError: (status: number, code: string, message: string) => Error;
  decryptVersionPayload: (row: VersionRow | null | undefined) => VersionPayload | null;
  normalizePayloadKind: (resource: VersionResource | null | undefined) => string;
  VERSIONED_KINDS: Set<string>;
  buildVersionPayload: (resource: VersionResource) => VersionPayload;
  versionPayloadHash: (payload: VersionPayload | null | undefined) => string;
  aiFlagsForPayload: (payload: VersionPayload | null | undefined) => AiPayloadFlags | null;
  clonePlainObject: (value: unknown) => Record<string, unknown>;
  latestVersionRow: (id: unknown) => VersionRow | null;
  computeVersionSummary: (
    from: VersionPayload | null | undefined,
    to: VersionPayload | null | undefined,
  ) => unknown;
  buildVersionRow: (row: BuildVersionRowInput) => VersionInsertRow;
  insertVersionRow: (row: VersionInsertRow) => number;
  rowToVersionMeta: (row: VersionInsertRow & { id: number }) => VersionMeta;
  logVersionError: (action: string, resourceId: unknown, err: unknown) => void;
  cleanupResourceVersions: (id: unknown) => unknown;
};

/** resources 行（restore 只读取 revision；事务内重查）。 */
type RestoreResourceRow = {
  revision?: unknown;
  [key: string]: unknown;
};

/** 恢复参数（revision 用于 CAS；actor/now 记审计与行时间）。 */
export interface ResourceRestoreEvidence {
  contentCacheCleared: number;
  affectedAggregates: number;
  cacheCleanupFailed: boolean;
}

type RestoreOptions = {
  revision?: unknown;
  actor?: string;
  now?: string;
  onConsistency?: (evidence: ResourceRestoreEvidence) => void;
};

/** prepareRestore 产物（资源视图、目标版本行、已校验 payload、revision）。 */
type RestoreState = {
  resource: ResourceView;
  targetRow: VersionRow;
  storedTargetPayload: VersionPayload;
  revisionValue: number;
};

/** 物化行端点结果（旧快照无 models 时为 null）。 */
type MaterializedTarget = {
  models: AiModelEntry[];
  mirrorEndpoints: unknown[];
};

function restoreWarnings(
  targetPayload: VersionPayload | null,
  currentResource: ResourceView | null,
  aiFlagsForPayload: (payload: VersionPayload | null | undefined) => AiPayloadFlags | null,
) {
  const warnings: string[] = [];
  if (!targetPayload || targetPayload.kind !== 'ai_model') return warnings;
  const flags = aiFlagsForPayload(targetPayload);
  const currentAi: Partial<AiView> = currentResource?.ai || {};
  if (flags?.requiresAuth && !currentAi.hasKey) {
    warnings.push('当前没有 API Key，恢复后需重新填写才能调用');
  }
  const pricing = targetPayload.ai?.pricing;
  if (
    !pricing ||
    typeof pricing !== 'object' ||
    pricing.mode === undefined ||
    pricing.expression === undefined
  ) {
    warnings.push('该版本早于表达式计费，计费方式已恢复为按量，表达式已清空');
  }
  return warnings;
}

function restoreNonAiResource(
  db: PlatformDatabase,
  resource: ResourceView,
  payload: VersionPayload,
  now: string,
) {
  if (payload.kind === 'rules') {
    db.prepare(
      `UPDATE resources
          SET content = ?, behavior = ?, format = ?,
              revision = revision + 1, updated_at = ?
        WHERE id = ?`,
    ).run(
      String(payload.content ?? ''),
      String(payload.behavior || 'classical'),
      String(payload.format || 'text'),
      now,
      resource.id,
    );
    return;
  }
  db.prepare(
    `UPDATE resources
        SET content = ?, revision = revision + 1, updated_at = ?
      WHERE id = ?`,
  ).run(String(payload.content ?? ''), now, resource.id);
}

/**
 * 恢复旧快照时归一 AI 鉴权方式：旧值 / 缺失 / 空 / 未知值 → auto，none 保持。
 * 只作用于本次恢复写入的资源行与新建快照，不修改被恢复的旧版本行。
 */
function normalizeRestorePayload(payload: VersionPayload) {
  if (!payload || payload.kind !== 'ai_model' || !payload.ai) return payload;
  const auth = normalizeAiAuthMode(payload.ai.auth);
  if (payload.ai.auth === auth) return payload;
  return { ...payload, ai: { ...payload.ai, auth } };
}

/*
 * 恢复模型列表：快照有 models 用 models；旧快照用快照 model 单条，
 * 避免恢复旧版本后残留当前的多模型列。行端点按「行端点 → 快照资源级兼容子集
 * → 该行类型默认端点」物化，保证恢复后每行都有实际生效端点。
 */
function restoredRowEndpoints(ai: PayloadAi, entry: AiModelEntry, resourceType: string) {
  if (entry.endpoints.length) return entry;
  const rowType = normalizeAiModelType(entry.type || resourceType);
  return {
    ...entry,
    endpoints: aiFallbackEndpointsForType(
      {
        endpoints: Array.isArray(ai.endpoints) ? ai.endpoints : [],
        protocol: ai.protocol,
      },
      rowType,
    ),
  };
}

/** 旧快照行没有行价时，把快照资源级 configured=true 的 pricing 复制到该行。 */
function withLegacyPricing(entry: AiModelEntry, legacyPricing: AiRowPricing | null) {
  if (!legacyPricing || entry.pricing?.configured === true) return entry;
  return { ...entry, pricing: { ...legacyPricing } };
}

/**
 * 恢复模型列表：
 * - 快照有 models：逐条 normalizeAiModelEntry（旧条目 upstream→model/mappings），
 *   行缺价时复制快照资源级配置价；
 * - 旧快照无 models：用快照 model 单条 `{model, mappings:[model]}`，同样复制旧价；
 * - 行端点按「行端点 → 快照资源级兼容子集 → 该行类型默认端点」物化。
 */
function restoreAiModels(ai: PayloadAi) {
  const modelType = normalizeAiModelType(ai.modelType);
  const legacyPricing = ai.pricing?.configured === true ? ai.pricing : null;
  const list = Array.isArray(ai.models) && ai.models.length ? ai.models : null;
  if (list) {
    return list.map((item) => {
      const entry = withLegacyPricing(normalizeAiModelEntry(item), legacyPricing);
      return restoredRowEndpoints(ai, entry, modelType);
    });
  }
  const model = String(ai.model || '').trim();
  if (!model) return [];
  const entry = withLegacyPricing(normalizeAiModelEntry({ model }), legacyPricing);
  return [restoredRowEndpoints(ai, entry, modelType)];
}

function restoredBillingUnits(pricing: Record<string, unknown>, modelType: string) {
  const defaultUnit = aiDefaultBillingUnit(modelType);
  const restoredUnit = normalizeAiBillingUnit(pricing.unit, defaultUnit);
  const billingUnit = aiBillingUnitCompatible(modelType, restoredUnit) ? restoredUnit : defaultUnit;
  const restoredSize = Number(pricing.unitSize);
  return {
    billingUnit,
    billingUnitSize:
      Number.isSafeInteger(restoredSize) && restoredSize > 0
        ? restoredSize
        : aiDefaultBillingUnitSize(modelType, billingUnit),
  };
}

function restoreAiResource(
  db: PlatformDatabase,
  resource: ResourceView,
  payload: VersionPayload,
  now: string,
  clonePlainObject: (value: unknown) => Record<string, unknown>,
) {
  const ai = payload.ai || {};
  const pricing = ai.pricing || {};
  const modelType = normalizeAiModelType(ai.modelType);
  const models = restoreAiModels(ai);
  const modelColumn = aiModelMirror({ models, modelType });
  // ai_endpoints / ai_protocol 兼容镜像：按首启用行（无启用取首行）重算，
  // 而不是照抄快照顶层 endpoints（旧快照顶层只是旧代码镜像）。
  const mirrorEndpoints = aiModelMirrorEndpoints({ models, modelType });
  const { billingUnit, billingUnitSize } = restoredBillingUnits(pricing, modelType);
  db.prepare(
    `UPDATE resources SET
       ai_protocol = ?, ai_endpoints = ?, ai_base_url = ?, ai_model = ?, ai_models = ?, ai_auth = ?,
       ai_model_type = ?, ai_capabilities = ?, ai_type_config = ?, ai_limits = ?,
       ai_thinking_policy = ?,
       ai_price_input = ?, ai_price_output = ?, ai_price_cache_write = ?, ai_price_cache_read = ?,
       ai_price_request = ?, ai_multiplier = ?, ai_pricing_configured = ?,
       ai_billing_mode = ?, ai_billing_expression = ?,
       ai_billing_unit = ?, ai_billing_unit_size = ?, ai_billing_unit_price = ?,
       revision = revision + 1, updated_at = ?
     WHERE id = ?`,
  ).run(
    String(aiEndpointProtocol(mirrorEndpoints, ai.protocol || 'anthropic')),
    JSON.stringify(mirrorEndpoints),
    String(ai.baseUrl || ''),
    modelColumn,
    JSON.stringify(models),
    normalizeAiAuthMode(ai.auth),
    // 1.32.2 及更早快照没有这 4 个字段：按 chat / 空能力 / 空配置恢复。
    modelType,
    '[]',
    JSON.stringify(clonePlainObject(ai.typeConfig)),
    JSON.stringify(clonePlainObject(ai.limits)),
    String(ai.thinkingPolicy || 'auto'),
    Number(pricing.input) || 0,
    Number(pricing.output) || 0,
    Number(pricing.cacheWrite) || 0,
    Number(pricing.cacheRead) || 0,
    Number(pricing.request) || 0,
    pricing.multiplier === undefined ? 1 : Number(pricing.multiplier) || 0,
    pricing.configured ? 1 : 0,
    // 1.27 / 1.33.0 之前的快照没有这些字段：按量 + 空表达式 + 默认单位。
    pricing.mode === 'per_request' || pricing.mode === 'per_unit' || pricing.mode === 'expression'
      ? pricing.mode
      : 'usage',
    typeof pricing.expression === 'string' ? pricing.expression : '',
    billingUnit,
    billingUnitSize,
    Number(pricing.unitPrice) || 0,
    now,
    resource.id,
  );
}

function prepareRestore(
  resourceId: unknown,
  versionId: unknown,
  revision: unknown,
  deps: RestoreDeps,
): RestoreState {
  const {
    db,
    requireResource,
    parsePositiveInt,
    versionError,
    decryptVersionPayload,
    normalizePayloadKind,
    VERSIONED_KINDS,
  } = deps;
  const resource = requireResource(resourceId);
  const versionValue = parsePositiveInt(versionId);
  const revisionValue = parsePositiveInt(revision);
  if (versionValue === null || revisionValue === null) {
    throw versionError(400, 'invalid_parameter', '请求参数无效');
  }

  const targetRow = db
    .prepare('SELECT * FROM resource_versions WHERE id = ? AND resource_id = ?')
    .get(versionValue, resource.id) as VersionRow | undefined;
  if (!targetRow) {
    throw versionError(404, 'version_not_found', '该版本不存在或已被保留策略清理');
  }
  const storedTargetPayload = decryptVersionPayload(targetRow);
  if (
    !storedTargetPayload ||
    storedTargetPayload.kind !== normalizePayloadKind(resource) ||
    !VERSIONED_KINDS.has(storedTargetPayload.kind)
  ) {
    throw versionError(422, 'payload_invalid', '版本内容校验失败，当前内容未改变');
  }
  if (storedTargetPayload.kind === 'ai_model' && !storedTargetPayload.ai) {
    throw versionError(422, 'payload_invalid', '版本内容校验失败，当前内容未改变');
  }
  return { resource, targetRow, storedTargetPayload, revisionValue };
}

/*
 * 恢复后的新版本 payload：目标快照其余字段保持原样（含旧计费缺省），
 * 只把行端点物化结果与首启用行镜像写回 models/endpoints，使新快照与资源实际
 * 状态一致，避免「当前版本」标记与内容哈希因端点物化而失配。
 * 旧快照（无 models）保持原样，不改变历史 payload 形状。
 */
function materializeRestoredPayload(
  targetPayload: VersionPayload,
  { models, mirrorEndpoints }: MaterializedTarget,
) {
  const ai = targetPayload?.ai || {};
  if (!Array.isArray(ai.models) || !ai.models.length) return targetPayload;
  return {
    ...targetPayload,
    ai: {
      ...ai,
      models: models.map((item) => ({
        ...item,
        endpoints: normalizeAiModelEndpoints(item.endpoints),
      })),
      endpoints: mirrorEndpoints,
    },
  };
}

/* 快照行端点的物化结果；旧快照（无 models）返回 null，保持原始 payload 语义。 */
function materializedTarget(targetPayload: VersionPayload | null | undefined) {
  const ai = targetPayload?.ai || {};
  if (targetPayload?.kind !== 'ai_model' || !Array.isArray(ai.models) || !ai.models.length) {
    return null;
  }
  const models = restoreAiModels(ai);
  const modelType = normalizeAiModelType(ai.modelType);
  return { models, mirrorEndpoints: aiModelMirrorEndpoints({ models, modelType }) };
}

function executeRestore(
  restore: RestoreState,
  revisionValue: number,
  actor: string,
  now: string,
  deps: RestoreDeps,
) {
  const { resource, targetRow, storedTargetPayload } = restore;
  const { db, findResourceRowById, rowToResource } = deps;
  const targetPayload = normalizeRestorePayload(storedTargetPayload);
  // no_change 与恢复写入都按物化后的行端点比较/保存（旧快照无 models 保持原样）。
  const targetMaterialized = materializedTarget(storedTargetPayload);
  const comparedPayload = targetMaterialized
    ? materializeRestoredPayload(storedTargetPayload, targetMaterialized)
    : storedTargetPayload;
  db.exec('BEGIN IMMEDIATE');
  const currentRow = findResourceRowById(resource.id);
  if (!currentRow) {
    throw deps.versionError(404, 'resource_not_found', '资源不存在或已删除');
  }
  const currentResource = rowToResource(currentRow);
  if (Number(currentRow.revision) !== revisionValue) {
    throw deps.versionError(409, 'revision_conflict', '资源已在其他地方被修改，请刷新后重新操作');
  }

  const currentPayload = deps.buildVersionPayload(currentResource);
  if (deps.versionPayloadHash(currentPayload) === deps.versionPayloadHash(comparedPayload)) {
    throw deps.versionError(409, 'no_change', '该版本与当前内容一致，无需恢复');
  }
  const warnings = restoreWarnings(targetPayload, currentResource, deps.aiFlagsForPayload);
  let restoredPayload = targetPayload;
  if (targetPayload.kind === 'ai_model') {
    restoreAiResource(db, currentResource, targetPayload, now, deps.clonePlainObject);
    // 记录恢复后的实际状态（物化端点 + 镜像），让「当前版本」标记与哈希一致。
    if (targetMaterialized) {
      restoredPayload = materializeRestoredPayload(targetPayload, targetMaterialized);
    }
  } else {
    restoreNonAiResource(db, currentResource, targetPayload, now);
  }

  const latest = deps.latestVersionRow(resource.id);
  const versionNo = latest ? Number(latest.version_no) + 1 : 1;
  const summary = deps.computeVersionSummary(currentPayload, restoredPayload);
  const row = deps.buildVersionRow({
    resourceId: resource.id,
    versionNo,
    createdAt: now,
    actor,
    source: 'restore',
    payload: restoredPayload,
    summary,
    restoredFromVersionNo: Number(targetRow.version_no),
  });
  const id = deps.insertVersionRow(row);
  const { newVersion, updatedAt, newRevision } = finishRestore(db, resource.id, row, id, deps);
  db.exec('COMMIT');
  return { newVersion, updatedAt, warnings, newRevision };
}

function finishRestore(
  db: PlatformDatabase,
  resourceId: number,
  row: VersionInsertRow,
  id: number,
  deps: RestoreDeps,
) {
  const updatedRow = db
    .prepare('SELECT revision, updated_at FROM resources WHERE id = ?')
    .get(resourceId) as RestoreResourceRow;
  const metaRow = { ...row, id, is_current: true };
  return {
    newVersion: deps.rowToVersionMeta(metaRow),
    updatedAt: updatedRow.updated_at,
    newRevision: Number(updatedRow.revision),
  };
}

/**
 * 资源回滚后的引用方缓存一致性（R-26 / AC-16）：
 * - 订阅输出缓存（subscription_content_cache）签名不含资源 revision，资源内容变化后
 *   不会自动失效；补清动作落在被复用的恢复服务内（管理端与 AI 提案共用）；
 * - 引用方聚合按统一反向引用判定收集；扫描超上限时保守清空全部订阅输出缓存；
 * - 清理失败不阻断恢复结果，通过证据 cacheCleanupFailed 与告警日志如实记录。
 */
function cleanupReferencingCaches(
  db: PlatformDatabase,
  resourceId: number,
  resourceKind: string,
  deps: RestoreDeps,
): { contentCacheCleared: number; affectedAggregates: number; cacheCleanupFailed: boolean } {
  try {
    const refs = referencingAggregateIdsForResource(db, resourceId, resourceKind);
    let contentCacheCleared = 0;
    if (refs.truncated) {
      const result = db.prepare('DELETE FROM subscription_content_cache').run();
      contentCacheCleared = Number(result.changes) || 0;
    } else if (refs.ids.length > 0) {
      const marks = refs.ids.map(() => '?').join(',');
      const result = db
        .prepare(`DELETE FROM subscription_content_cache WHERE aggregate_id IN (${marks})`)
        .run(...refs.ids);
      contentCacheCleared = Number(result.changes) || 0;
    }
    return {
      contentCacheCleared,
      affectedAggregates: refs.truncated ? refs.total : refs.ids.length,
      cacheCleanupFailed: false,
    };
  } catch (err) {
    deps.logVersionError('引用方缓存清理失败', resourceId, err);
    return { contentCacheCleared: 0, affectedAggregates: 0, cacheCleanupFailed: true };
  }
}

function finishRestoreCleanup(
  deps: RestoreDeps,
  restore: { resource: { id: number; kind?: unknown } },
  onConsistency: RestoreOptions['onConsistency'],
): void {
  try {
    deps.cleanupResourceVersions(restore.resource.id);
  } catch (err) {
    deps.logVersionError('清理失败', restore.resource.id, err);
  }
  const evidence = cleanupReferencingCaches(
    deps.db,
    restore.resource.id,
    String((restore.resource as { kind?: unknown }).kind ?? ''),
    deps,
  );
  if (!onConsistency) return;
  try {
    onConsistency(evidence);
  } catch {
    /* 证据回调异常不影响恢复结果 */
  }
}

export function createRestoreResourceVersion(deps: RestoreDeps) {
  return function restoreResourceVersion(
    resourceId: unknown,
    versionId: unknown,
    {
      revision,
      actor = 'admin',
      now = new Date().toISOString(),
      onConsistency,
    }: RestoreOptions = {},
  ) {
    const restore = prepareRestore(resourceId, versionId, revision, deps);
    /*
     * no_change 用旧快照的原始内容比较：旧快照里的 x-api-key / bearer 与当前
     * auto 在原始内容上不同，仍视为一次有效恢复并归一后写入；真正相同的快照
     * 依旧返回 409。
     */
    let result;

    try {
      result = executeRestore(restore, restore.revisionValue, actor, now, deps);
    } catch (err) {
      try {
        deps.db.exec('ROLLBACK');
      } catch {
        /* 事务未开始或已结束 */
      }
      if (err instanceof HttpError) throw err;
      deps.logVersionError('恢复失败', restore.resource.id, err);
      throw deps.versionError(500, 'restore_failed', '恢复失败，当前内容未改变，请稍后重试');
    }

    finishRestoreCleanup(deps, restore, onConsistency);
    const { newVersion, updatedAt, warnings, newRevision } = result;
    return {
      resourceId: restore.resource.id,
      revision: newRevision,
      updatedAt,
      version: {
        id: newVersion.id,
        versionNo: newVersion.versionNo,
        createdAt: newVersion.createdAt,
        source: newVersion.source,
        actor: newVersion.actor,
        contentBytes: newVersion.contentBytes,
        contentHash: newVersion.contentHash,
        restoredFromVersionNo: newVersion.restoredFromVersionNo,
        payloadVersion: newVersion.payloadVersion,
        isCurrent: true,
        aiFlags: newVersion.aiFlags,
      },
      warnings,
    };
  };
}
