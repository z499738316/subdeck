/*
 * 资源版本恢复域（S4-14 自 src/versions.js 原样移出）。
 * CAS、no_change、事务、错误映射和提交后清理顺序不变；共享 helper 由根门面窄接线注入。
 */
import { db, findResourceRowById, rowToResource } from '../../db.js';
import { HttpError } from '../../errors.js';
import {
  aiBillingUnitCompatible,
  aiDefaultBillingUnit,
  aiDefaultBillingUnitSize,
  normalizeAiAuthMode,
  normalizeAiBillingUnit,
  normalizeAiModelType,
} from '../../shared/ai/protocol/index.js';

function restoreWarnings(targetPayload, currentResource, aiFlagsForPayload) {
  const warnings = [];
  if (!targetPayload || targetPayload.kind !== 'ai_model') return warnings;
  const flags = aiFlagsForPayload(targetPayload);
  const currentAi = currentResource?.ai || {};
  if (flags.requiresAuth && !currentAi.hasKey) {
    warnings.push('当前没有 API Key，恢复后需重新填写才能调用');
  }
  if (flags.allowPrivate && !currentAi.allowPrivate) {
    warnings.push('该版本允许访问本机/局域网，恢复后会重新开启');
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

function restoreNonAiResource(resource, payload, now) {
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
function normalizeRestorePayload(payload) {
  if (!payload || payload.kind !== 'ai_model' || !payload.ai) return payload;
  const auth = normalizeAiAuthMode(payload.ai.auth);
  if (payload.ai.auth === auth) return payload;
  return { ...payload, ai: { ...payload.ai, auth } };
}

function restoreAiResource(resource, payload, now, clonePlainObject) {
  const ai = payload.ai || {};
  const pricing = ai.pricing || {};
  const modelType = normalizeAiModelType(ai.modelType);
  const defaultUnit = aiDefaultBillingUnit(modelType);
  const restoredUnit = normalizeAiBillingUnit(pricing.unit, defaultUnit);
  const billingUnit = aiBillingUnitCompatible(modelType, restoredUnit) ? restoredUnit : defaultUnit;
  const restoredSize = Number(pricing.unitSize);
  const billingUnitSize =
    Number.isSafeInteger(restoredSize) && restoredSize > 0
      ? restoredSize
      : aiDefaultBillingUnitSize(modelType, billingUnit);
  db.prepare(
    `UPDATE resources SET
       ai_protocol = ?, ai_endpoints = ?, ai_base_url = ?, ai_model = ?, ai_auth = ?,
       ai_model_type = ?, ai_capabilities = ?, ai_type_config = ?, ai_limits = ?,
       ai_allow_private = ?, ai_thinking_policy = ?,
       ai_price_input = ?, ai_price_output = ?, ai_price_cache_write = ?, ai_price_cache_read = ?,
       ai_price_request = ?, ai_multiplier = ?, ai_pricing_configured = ?,
       ai_billing_mode = ?, ai_billing_expression = ?,
       ai_billing_unit = ?, ai_billing_unit_size = ?, ai_billing_unit_price = ?,
       revision = revision + 1, updated_at = ?
     WHERE id = ?`,
  ).run(
    String(ai.protocol || 'anthropic'),
    JSON.stringify(Array.isArray(ai.endpoints) ? ai.endpoints : []),
    String(ai.baseUrl || ''),
    String(ai.model || ''),
    normalizeAiAuthMode(ai.auth),
    // 1.32.2 及更早快照没有这 4 个字段：按 chat / 空能力 / 空配置恢复。
    modelType,
    JSON.stringify(Array.isArray(ai.capabilities) ? ai.capabilities : []),
    JSON.stringify(clonePlainObject(ai.typeConfig)),
    JSON.stringify(clonePlainObject(ai.limits)),
    ai.allowPrivate ? 1 : 0,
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

function prepareRestore(resourceId, versionId, revision, deps) {
  const {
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
    .get(versionValue, resource.id);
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

function executeRestore(restore, revisionValue, actor, now, deps) {
  const { resource, targetRow, storedTargetPayload } = restore;
  const targetPayload = normalizeRestorePayload(storedTargetPayload);
  let newVersion, updatedAt, warnings, newRevision;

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
  if (deps.versionPayloadHash(currentPayload) === deps.versionPayloadHash(storedTargetPayload)) {
    throw deps.versionError(409, 'no_change', '该版本与当前内容一致，无需恢复');
  }
  warnings = restoreWarnings(targetPayload, currentResource, deps.aiFlagsForPayload);

  if (targetPayload.kind === 'ai_model') {
    restoreAiResource(currentResource, targetPayload, now, deps.clonePlainObject);
  } else {
    restoreNonAiResource(currentResource, targetPayload, now);
  }

  const latest = deps.latestVersionRow(resource.id);
  const versionNo = latest ? Number(latest.version_no) + 1 : 1;
  const summary = deps.computeVersionSummary(currentPayload, targetPayload);
  const row = deps.buildVersionRow({
    resourceId: resource.id,
    versionNo,
    createdAt: now,
    actor,
    source: 'restore',
    payload: targetPayload,
    summary,
    restoredFromVersionNo: Number(targetRow.version_no),
  });
  const id = deps.insertVersionRow(row);
  const updatedRow = db
    .prepare('SELECT revision, updated_at FROM resources WHERE id = ?')
    .get(resource.id);
  newRevision = Number(updatedRow.revision);
  updatedAt = updatedRow.updated_at;
  newVersion = deps.rowToVersionMeta({ ...row, id, is_current: true });
  db.exec('COMMIT');
  return { newVersion, updatedAt, warnings, newRevision };
}

export function createRestoreResourceVersion(deps) {
  return function restoreResourceVersion(
    resourceId,
    versionId,
    { revision, actor = 'admin', now = new Date().toISOString() } = {},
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
        db.exec('ROLLBACK');
      } catch {
        /* 事务未开始或已结束 */
      }
      if (err instanceof HttpError) throw err;
      deps.logVersionError('恢复失败', restore.resource.id, err);
      throw deps.versionError(500, 'restore_failed', '恢复失败，当前内容未改变，请稍后重试');
    }

    try {
      deps.cleanupResourceVersions(restore.resource.id);
    } catch (err) {
      deps.logVersionError('清理失败', restore.resource.id, err);
    }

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
