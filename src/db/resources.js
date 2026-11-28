import { db } from './connection.js';
import { decryptSecret, maskSecret } from '../infra/crypto.js';
import {
  parseAiCapabilities,
  parseAiJsonObject,
  isPlainObject,
  serializeAiModelType,
  normalizeBillingMode,
  serializeAiBillingUnit,
  serializeAiBillingUnitSize,
  serializeAiModelsColumn,
  rowToResource,
} from './ai-mapping.js';
import { normalizeAiAuthMode } from '../shared/ai/protocol/index.js';
import { serializeAiBudget } from '../shared/ai/budget-config.js';
import { aiModelMirror } from '../shared/ai/models.js';

export function listResourceRows({ withContent = true } = {}) {
  const cols = withContent
    ? '*'
    : 'id, slug, name, kind, rule_type, behavior, format, interval, description, access_token, enabled, revision, source_url, source_auto_update, source_interval, source_synced_at, source_checked_at, source_error, ai_protocol, ai_endpoints, ai_base_url, ai_model, ai_models, ai_model_type, ai_capabilities, ai_type_config, ai_limits, ai_auth, ai_key, ai_allow_private, ai_thinking_policy, ai_price_input, ai_price_output, ai_price_cache_write, ai_price_cache_read, ai_price_request, ai_multiplier, ai_pricing_configured, ai_billing_mode, ai_billing_expression, ai_billing_unit, ai_billing_unit_size, ai_billing_unit_price, ai_budget, ai_key_strategy, tvbox_epg_template, tvbox_logo_template, created_at, updated_at, length(content) AS content_length';
  // 合并进 AI 集群的旧资源只在归档列保留，列表/计数不展示；详情仍可按 id 读取。
  return db
    .prepare(
      `SELECT ${cols} FROM resources WHERE merged_into IS NULL ORDER BY updated_at DESC, id DESC`,
    )
    .all();
}

export function listResourcesByKind(kind) {
  return db
    .prepare('SELECT * FROM resources WHERE kind = ? AND merged_into IS NULL ORDER BY id ASC')
    .all(String(kind))
    .map(rowToResource);
}

export function findResourceById(id) {
  return rowToResource(db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(id)));
}

export function findResourceRowById(id) {
  return db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(id));
}

export function findResourceBySlug(slug) {
  return rowToResource(db.prepare('SELECT * FROM resources WHERE slug = ?').get(String(slug)));
}

/** INSERT 前 14 个绑定值：资源基础字段与源同步时间。 */
function resourceBaseValues(resource, sourceUrl, now) {
  return [
    resource.slug,
    resource.name,
    resource.kind,
    resource.ruleType || '',
    resource.behavior,
    resource.format,
    resource.interval,
    resource.description,
    resource.content,
    sourceUrl,
    resource.sourceAutoUpdate === false ? 0 : 1,
    Number(resource.sourceInterval) || 21600,
    sourceUrl ? now : null,
    sourceUrl ? now : null,
  ];
}

/** ai_model 兼容镜像：提交了非空模型列表时取首个启用条目，否则保持旧单模型语义。 */
function aiModelColumnValue(resource, ai) {
  if (resource.kind !== 'ai_model') return ai.model || '';
  if (Array.isArray(ai.models) && ai.models.length) return aiModelMirror(ai);
  return ai.model || '';
}

/** INSERT 中段 13 个绑定值：AI 协议/端点/模型列表与鉴权、密钥、私有地址策略。 */
function resourceAiValues(resource, ai, aiModelType) {
  return [
    ai.protocol || '',
    JSON.stringify(Array.isArray(ai.endpoints) && ai.endpoints.length ? ai.endpoints : []),
    ai.baseUrl || '',
    aiModelColumnValue(resource, ai),
    resource.kind === 'ai_model' ? serializeAiModelsColumn(ai) : '[]',
    aiModelType,
    resource.kind === 'ai_model'
      ? JSON.stringify(Array.isArray(ai.capabilities) ? ai.capabilities : [])
      : '[]',
    resource.kind === 'ai_model'
      ? JSON.stringify(isPlainObject(ai.typeConfig) ? ai.typeConfig : {})
      : '{}',
    resource.kind === 'ai_model' ? JSON.stringify(isPlainObject(ai.limits) ? ai.limits : {}) : '{}',
    resource.kind === 'ai_model' ? normalizeAiAuthMode(ai.auth) : ai.auth || '',
    resource.aiKeyCipher || '',
    ai.allowPrivate ? 1 : 0,
    ai.thinkingPolicy || 'auto',
  ];
}

/** INSERT 后段 12 个绑定值：计费价格、倍率、模式/表达式与计费单位。 */
function resourcePricingValues(pricing, billingUnit, billingUnitSize) {
  return [
    Number(pricing.input) || 0,
    Number(pricing.output) || 0,
    Number(pricing.cacheWrite) || 0,
    Number(pricing.cacheRead) || 0,
    Number(pricing.request) || 0,
    pricing.multiplier === undefined ? 1 : Number(pricing.multiplier) || 0,
    pricing.configured ? 1 : 0,
    normalizeBillingMode(pricing.mode),
    typeof pricing.expression === 'string' ? pricing.expression : '',
    billingUnit,
    billingUnitSize,
    Number(pricing.unitPrice) || 0,
  ];
}

/** INSERT 末段 6 个绑定值：预算、key 策略、访问密钥、启用与时间戳。 */
function resourceMetaValues(resource, ai, now) {
  return [
    resource.kind === 'ai_model' ? serializeAiBudget(ai.budget) : '',
    ai.keyStrategy === 'first' ? 'first' : 'rotate',
    resource.accessToken || null,
    resource.enabled ? 1 : 0,
    now,
    now,
  ];
}

function insertResourceValues(resource, fields) {
  const { now, sourceUrl, ai, pricing, aiModelType, billingUnit, billingUnitSize } = fields;
  return [].concat(
    resourceBaseValues(resource, sourceUrl, now),
    resourceAiValues(resource, ai, aiModelType),
    resourcePricingValues(pricing, billingUnit, billingUnitSize),
    resourceMetaValues(resource, ai, now),
  );
}

/*
 * 1a：resources.ai_key 仅保留作回滚/旧数据读取；新提交的密钥同步到有序列表，
 * 否则网关（只读 ai_upstream_keys）在重启前拿不到新密钥。按密文幂等去重。
 */
function syncAiKeyRow(resourceId, keyCipher) {
  const cipher = String(keyCipher || '');
  if (!cipher) return;
  const rows = db
    .prepare(
      'SELECT key_cipher FROM ai_upstream_keys WHERE resource_id = ? ORDER BY sort ASC, id ASC',
    )
    .all(Number(resourceId));
  if (rows.some((row) => row.key_cipher === cipher)) return;
  const plain = decryptSecret(cipher);
  const prefix = plain ? maskSecret(plain) : '';
  db.prepare(
    `INSERT INTO ai_upstream_keys
       (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
     VALUES (?, ?, ?, ?, 1, 10, ?, ?)`,
  ).run(
    Number(resourceId),
    rows.length ? `密钥 ${rows.length + 1}` : '密钥 1',
    cipher,
    prefix,
    rows.length,
    new Date().toISOString(),
  );
}

export function insertResource(resource) {
  const now = new Date().toISOString();
  const sourceUrl = resource.sourceUrl || '';
  const ai = resource.ai || {};
  const pricing = ai.pricing || {};
  const aiModelType = resource.kind === 'ai_model' ? serializeAiModelType(ai.modelType) : '';
  const billingUnit = serializeAiBillingUnit(pricing, aiModelType || 'chat');
  const billingUnitSize = serializeAiBillingUnitSize(pricing, aiModelType || 'chat', billingUnit);
  const result = db
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, rule_type, behavior, format, interval, description, content, source_url,
         source_auto_update, source_interval, source_synced_at, source_checked_at, source_error,
         ai_protocol, ai_endpoints, ai_base_url, ai_model, ai_models,
         ai_model_type, ai_capabilities, ai_type_config, ai_limits,
         ai_auth, ai_key, ai_allow_private,
         ai_thinking_policy, ai_price_input, ai_price_output, ai_price_cache_write,
         ai_price_cache_read, ai_price_request, ai_multiplier, ai_pricing_configured,
         ai_billing_mode, ai_billing_expression, ai_billing_unit, ai_billing_unit_size,
         ai_billing_unit_price, ai_budget, ai_key_strategy,
         access_token, enabled, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?, '',
               ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?, ?, ?, ?,
               ?, ?, 1, ?, ?)`,
    )
    .run(
      ...insertResourceValues(resource, {
        now,
        sourceUrl,
        ai,
        pricing,
        aiModelType,
        billingUnit,
        billingUnitSize,
      }),
    );
  syncAiKeyRow(result.lastInsertRowid, resource.aiKeyCipher);
  return findResourceById(result.lastInsertRowid);
}

function preservedResourceFields(id, resource) {
  /*
   * AI 密钥列只在显式传入 aiKeyCipher 时改写。普通保存（例如切换启停）
   * 不会把已保存的密钥清空；需要清除时应传 null。
   */
  const ai = resource.ai || {};
  const pricing = ai.pricing || {};
  let aiKeyCipher = resource.aiKeyCipher;
  if (aiKeyCipher === undefined) {
    aiKeyCipher =
      db.prepare('SELECT ai_key FROM resources WHERE id = ?').get(Number(id))?.ai_key || '';
  }
  // D8 预算/策略同样只在 AI 资源提交了值或显式保留时写入；普通旧调用不丢配置。
  const existingAiBudget =
    ai.budget === undefined
      ? db.prepare('SELECT ai_budget FROM resources WHERE id = ?').get(Number(id))?.ai_budget || ''
      : serializeAiBudget(ai.budget);
  const existingKeyStrategy =
    ai.keyStrategy === undefined
      ? db.prepare('SELECT ai_key_strategy FROM resources WHERE id = ?').get(Number(id))
          ?.ai_key_strategy || 'rotate'
      : ai.keyStrategy === 'first'
        ? 'first'
        : 'rotate';
  /*
   * 1.33.0 的四个类型字段同样只在提交了值或显式保留时写入；toggle/旧调用
   * 不携带 ai.modelType 时不能清空已有类型、能力、类型配置与通用限制。
   */
  const existingAiTypeColumns =
    ai.modelType === undefined ||
    ai.capabilities === undefined ||
    ai.typeConfig === undefined ||
    ai.limits === undefined ||
    ai.models === undefined
      ? db
          .prepare(
            'SELECT ai_model_type, ai_capabilities, ai_type_config, ai_limits, ai_models FROM resources WHERE id = ?',
          )
          .get(Number(id)) || {}
      : {};
  return {
    ai,
    pricing,
    aiKeyCipher,
    existingAiBudget,
    existingKeyStrategy,
    existingAiTypeColumns,
  };
}

/*
 * ai_models 与 ai_model 镜像：未提交 models 时保留旧列（toggle/旧调用不清空）；
 * 提交了 models 时写新值，并按首个启用条目同步 ai_model 兼容镜像。
 */
function nextAiModelColumns(resource, ai, existingAiTypeColumns) {
  if (resource.kind !== 'ai_model') return { nextAiModel: ai.model || '', nextAiModels: '[]' };
  const nextAiModels =
    ai.models === undefined
      ? String(existingAiTypeColumns.ai_models ?? '[]')
      : serializeAiModelsColumn(ai);
  const nextAiModel = ai.models === undefined ? ai.model || '' : aiModelMirror(ai);
  return { nextAiModel, nextAiModels };
}

/* 类型列：未提交时保留旧值（toggle/旧调用不清空），提交了按归一值写入。 */
function nextAiTypeColumns(resource, ai, existingAiTypeColumns) {
  const nextModelType =
    resource.kind === 'ai_model'
      ? ai.modelType === undefined
        ? serializeAiModelType(existingAiTypeColumns.ai_model_type)
        : serializeAiModelType(ai.modelType)
      : '';
  const nextCapabilities =
    resource.kind === 'ai_model'
      ? JSON.stringify(
          Array.isArray(ai.capabilities)
            ? ai.capabilities
            : parseAiCapabilities(existingAiTypeColumns.ai_capabilities),
        )
      : '[]';
  const nextTypeConfig =
    resource.kind === 'ai_model'
      ? JSON.stringify(
          ai.typeConfig === undefined
            ? parseAiJsonObject(existingAiTypeColumns.ai_type_config)
            : isPlainObject(ai.typeConfig)
              ? ai.typeConfig
              : {},
        )
      : '{}';
  const nextLimits =
    resource.kind === 'ai_model'
      ? JSON.stringify(
          ai.limits === undefined
            ? parseAiJsonObject(existingAiTypeColumns.ai_limits)
            : isPlainObject(ai.limits)
              ? ai.limits
              : {},
        )
      : '{}';
  return { nextModelType, nextCapabilities, nextTypeConfig, nextLimits };
}

function nextResourceAiColumns(resource, { ai, pricing, existingAiTypeColumns }) {
  const { nextModelType, nextCapabilities, nextTypeConfig, nextLimits } = nextAiTypeColumns(
    resource,
    ai,
    existingAiTypeColumns,
  );
  const { nextAiModel, nextAiModels } = nextAiModelColumns(resource, ai, existingAiTypeColumns);
  const nextBillingUnit = serializeAiBillingUnit(pricing, nextModelType || 'chat');
  const nextBillingUnitSize = serializeAiBillingUnitSize(
    pricing,
    nextModelType || 'chat',
    nextBillingUnit,
  );
  return {
    nextAiModel,
    nextAiModels,
    nextModelType,
    nextCapabilities,
    nextTypeConfig,
    nextLimits,
    nextBillingUnit,
    nextBillingUnitSize,
  };
}

function updateResourceBaseValues(resource) {
  return [
    resource.slug,
    resource.name,
    resource.kind,
    resource.ruleType || '',
    resource.behavior,
    resource.format,
    resource.interval,
    resource.description,
    resource.content,
    resource.sourceUrl || '',
    resource.sourceAutoUpdate === false ? 0 : 1,
    Number(resource.sourceInterval) || 21600,
  ];
}

function updateResourceAiValues(resource, ai, aiKeyCipher, next) {
  return [
    ai.protocol || '',
    JSON.stringify(Array.isArray(ai.endpoints) && ai.endpoints.length ? ai.endpoints : []),
    ai.baseUrl || '',
    next.nextAiModel,
    next.nextAiModels,
    next.nextModelType,
    next.nextCapabilities,
    next.nextTypeConfig,
    next.nextLimits,
    resource.kind === 'ai_model' ? normalizeAiAuthMode(ai.auth) : ai.auth || '',
    aiKeyCipher || '',
    ai.allowPrivate ? 1 : 0,
    ai.thinkingPolicy || 'auto',
  ];
}

function updateResourcePricingValues(pricing, next) {
  return [
    Number(pricing.input) || 0,
    Number(pricing.output) || 0,
    Number(pricing.cacheWrite) || 0,
    Number(pricing.cacheRead) || 0,
    Number(pricing.request) || 0,
    pricing.multiplier === undefined ? 1 : Number(pricing.multiplier) || 0,
    pricing.configured ? 1 : 0,
    normalizeBillingMode(pricing.mode),
    typeof pricing.expression === 'string' ? pricing.expression : '',
    next.nextBillingUnit,
    next.nextBillingUnitSize,
    Number(pricing.unitPrice) || 0,
  ];
}

function updateResourceValues(resource, now, id, preserved, next) {
  const { ai, pricing, aiKeyCipher, existingAiBudget, existingKeyStrategy } = preserved;
  return [
    ...updateResourceBaseValues(resource),
    ...updateResourceAiValues(resource, ai, aiKeyCipher, next),
    ...updateResourcePricingValues(pricing, next),
    existingAiBudget,
    existingKeyStrategy,
    resource.accessToken || null,
    resource.enabled ? 1 : 0,
    now,
    Number(id),
  ];
}

export function updateResource(id, resource, { resetSourceSync = false } = {}) {
  const now = new Date().toISOString();
  if (resetSourceSync) {
    db.prepare(
      `UPDATE resources SET source_synced_at = NULL, source_checked_at = NULL, source_error = ''
       WHERE id = ?`,
    ).run(Number(id));
  }
  const preserved = preservedResourceFields(id, resource);
  const next = nextResourceAiColumns(resource, preserved);
  db.prepare(
    `UPDATE resources SET
      slug = ?, name = ?, kind = ?, rule_type = ?, behavior = ?, format = ?, interval = ?,
      description = ?, content = ?, source_url = ?, source_auto_update = ?, source_interval = ?,
      ai_protocol = ?, ai_endpoints = ?, ai_base_url = ?, ai_model = ?, ai_models = ?,
      ai_model_type = ?, ai_capabilities = ?, ai_type_config = ?, ai_limits = ?,
      ai_auth = ?, ai_key = ?,
      ai_allow_private = ?, ai_thinking_policy = ?,
      ai_price_input = ?, ai_price_output = ?, ai_price_cache_write = ?, ai_price_cache_read = ?,
      ai_price_request = ?, ai_multiplier = ?, ai_pricing_configured = ?,
      ai_billing_mode = ?, ai_billing_expression = ?, ai_billing_unit = ?,
      ai_billing_unit_size = ?, ai_billing_unit_price = ?, ai_budget = ?, ai_key_strategy = ?,
      access_token = ?, enabled = ?,
      revision = revision + 1, updated_at = ?
     WHERE id = ?`,
  ).run(...updateResourceValues(resource, now, id, preserved, next));
  if (resource.aiKeyChanged !== false && resource.aiKeyCipher !== undefined) {
    // 显式清空旧 Key（旧 API clearKey/迁移脚本）同步清空有序列表；普通保存不会走到这里。
    if (String(resource.aiKeyCipher || '')) syncAiKeyRow(id, resource.aiKeyCipher);
    else db.prepare('DELETE FROM ai_upstream_keys WHERE resource_id = ?').run(Number(id));
  }
  return findResourceById(id);
}

export function deleteResource(id) {
  return db.prepare('DELETE FROM resources WHERE id = ?').run(Number(id)).changes > 0;
}

/** D8：只更新 AI 模型预算，不触碰内容、密钥或计费字段。 */
export function updateResourceAiBudget(id, budget) {
  const now = new Date().toISOString();
  const serialized = serializeAiBudget(budget);
  const result = db
    .prepare(
      `UPDATE resources SET ai_budget = ?, revision = revision + 1, updated_at = ? WHERE id = ?`,
    )
    .run(serialized, now, Number(id));
  return result.changes > 0 ? findResourceById(id) : null;
}

/** D8：只更新上游 key 策略（rotate / first）。 */
export function updateResourceAiKeyStrategy(id, strategy) {
  const value = strategy === 'first' ? 'first' : 'rotate';
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE resources SET ai_key_strategy = ?, revision = revision + 1, updated_at = ? WHERE id = ?`,
  ).run(value, now, Number(id));
  return findResourceById(id);
}

/** W2-D4：只更新 TVBox EPG / 台标模板，不触碰内容或其他字段。 */
export function updateResourceTvboxTemplates(id, { epgTemplate = '', logoTemplate = '' } = {}) {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `UPDATE resources SET tvbox_epg_template = ?, tvbox_logo_template = ?,
         revision = revision + 1, updated_at = ? WHERE id = ?`,
    )
    .run(String(epgTemplate || ''), String(logoTemplate || ''), now, Number(id));
  return result.changes > 0 ? findResourceById(id) : null;
}
