import {
  aiBillingUnitCompatible,
  aiDefaultBillingUnit,
  aiDefaultBillingUnitSize,
  defaultAiEndpoints,
  inferAiModelType,
  normalizeAiAuthMode,
  normalizeAiBillingUnit,
  normalizeAiEndpointType,
  normalizeAiModelType,
  AI_TTS_RESAVE_MESSAGE,
  ttsResaveReasons,
} from './shared/ai/protocol/index.js';
import { parseAiBudget, serializeAiBudget } from './shared/ai/budget-config.js';
import { db, dbLogger } from './db/connection.js';
import { runMigrations } from './db/migrations/index.js';
import { migrateAiModelTypes as migrateAiModelTypesWithParser } from './db/migrations/ai-model-types.js';

export { DB_PATH, db } from './db/connection.js';
export { MCP_SCHEMA_VERSION, MCP_TABLES } from './db/migrations/mcp-schema.js';
export { migrateAiEndpoints } from './db/migrations/ai-endpoints.js';
export { migrateTtsResources } from './db/migrations/tts-resources.js';
export {
  getSetting,
  setSetting,
  deleteSetting,
  listSubscriptionStates,
  isSubscriptionEnabled,
  setSubscriptionEnabled,
  deleteSubscriptionState,
  renameSubscriptionState,
  getSubscriptionAccessToken,
  hasSubscriptionAccessToken,
  setSubscriptionAccessToken,
  deleteSubscriptionAccessToken,
  renameSubscriptionAccessToken,
} from './db/settings-store.js';

export function migrateAiModelTypes({ logger = dbLogger } = {}) {
  return migrateAiModelTypesWithParser({ logger, parseAiEndpointList });
}

const DB_BOOT_DEPS = Object.freeze({ parseAiEndpointList });
runMigrations(DB_BOOT_DEPS);

/**
 * 解析 ai_endpoints 列。老数据或损坏的 JSON 都按旧 protocol 派生默认端点，
 * 保证升级后现有模型继续可用；写回时由 normalizeAiModelConfig 重新校验。
 */
function parseAiEndpointList(value) {
  if (!value) return [];
  try {
    const list = JSON.parse(value);
    if (!Array.isArray(list) || !list.length) return [];
    return list
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const typeResult = normalizeAiEndpointType(item.type);
        if (typeResult.error) return null;
        const path = String(item.path ?? '').trim();
        if (!path) return null;
        return {
          type: typeResult.value,
          path,
          method: String(item.method || 'POST').toUpperCase(),
        };
      })
      .filter(Boolean);
  } catch {
    /* 损坏的端点配置回落到 protocol 派生 */
    return [];
  }
}

function parseAiEndpoints(value, protocol) {
  const endpoints = parseAiEndpointList(value);
  return endpoints.length ? endpoints : defaultAiEndpoints(protocol);
}

/** 读取 ai_capabilities：保留非法/未知字符串，供管理端提示与阻止保存。 */
function parseAiCapabilities(value) {
  if (!value) return [];
  try {
    const list = JSON.parse(value);
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const text = item.trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      out.push(text);
    }
    return out;
  } catch {
    return [];
  }
}

function parseAiJsonObject(value) {
  if (!value) return {};
  try {
    const data = JSON.parse(value);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 写入前归一模型类型；缺失时按 chat，保证旧调用不清空类型语义。 */
function serializeAiModelType(value) {
  return value ? normalizeAiModelType(value) : 'chat';
}

/*
 * 计费方式读取归一：非法/缺失一律按 usage（1.27 行为），
 * modeUnknown 只用于管理端提示，不参与计费。
 */
function normalizeBillingMode(value) {
  return value === 'per_request' || value === 'per_unit' || value === 'expression'
    ? value
    : 'usage';
}

/** 持久化计费单位：不兼容/缺失时回落到模型类型的默认单位。 */
function serializeAiBillingUnit(pricing, modelType) {
  const fallback = aiDefaultBillingUnit(modelType);
  const unit = normalizeAiBillingUnit(pricing?.unit, fallback);
  return aiBillingUnitCompatible(modelType, unit) ? unit : fallback;
}

/** 持久化单位数量：只接受正整数；0/缺失按该单位的推荐值保存。 */
function serializeAiBillingUnitSize(pricing, modelType, unit) {
  const size = Number(pricing?.unitSize);
  return Number.isSafeInteger(size) && size > 0
    ? size
    : aiDefaultBillingUnitSize(modelType, unit);
}

export function rowToResource(row) {
  if (!row) return null;
  // 未执行迁移的旧测试库/旧行也按新类型读取。
  const kind = row.kind === 'mihomo_rules' ? 'rules' : row.kind;
  const aiProtocol = row.ai_protocol || 'anthropic';
  const ai = row.kind === 'ai_model'
    ? (() => {
        const endpoints = parseAiEndpoints(row.ai_endpoints, aiProtocol);
        const storedType = String(row.ai_model_type || '').trim();
        // 类型为空时按端点语义 / 模型名兜底推断，不写库；迁移会在启动时回填。
        const modelType = storedType
          ? normalizeAiModelType(storedType)
          : inferAiModelType({ endpoints, model: row.ai_model || '' });
        const storedUnit = String(row.ai_billing_unit || '').trim();
        const defaultUnit = aiDefaultBillingUnit(modelType);
        const unit =
          aiBillingUnitCompatible(modelType, storedUnit) ? storedUnit : defaultUnit;
        const storedUnitSize = Number(row.ai_billing_unit_size);
        const unitSize =
          Number.isSafeInteger(storedUnitSize) && storedUnitSize > 0
            ? storedUnitSize
            : aiDefaultBillingUnitSize(modelType, unit);
        return {
          protocol: aiProtocol,
          endpoints,
          baseUrl: row.ai_base_url || '',
          model: row.ai_model || '',
          modelType,
          capabilities: parseAiCapabilities(row.ai_capabilities),
          typeConfig: parseAiJsonObject(row.ai_type_config),
          limits: parseAiJsonObject(row.ai_limits),
          // 旧库可能残留 x-api-key / bearer / 空值；读取视图统一归一为 auto，
          // 不要求回写数据库，none 保持不变。
          auth: normalizeAiAuthMode(row.ai_auth),
          allowPrivate: Boolean(row.ai_allow_private),
          thinkingPolicy: row.ai_thinking_policy || 'auto',
          hasKey: Boolean(row.ai_key),
          /* D8：预算配置与上游 key 策略只返回管理端；公开网关响应不包含。 */
          budget: parseAiBudget(row.ai_budget || ''),
          keyStrategy: row.ai_key_strategy === 'first' ? 'first' : 'rotate',
          /* 旧行没有列时按未配置读取；这里是唯一返回计费字段的位置，仅管理端使用。 */
          pricing: {
            mode: normalizeBillingMode(row.ai_billing_mode),
            expression: typeof row.ai_billing_expression === 'string'
              ? row.ai_billing_expression
              : '',
            ...(row.ai_billing_mode !== undefined &&
            row.ai_billing_mode !== null &&
            !['usage', 'per_request', 'per_unit', 'expression'].includes(row.ai_billing_mode)
              ? { modeUnknown: true }
              : {}),
            input: Number(row.ai_price_input) || 0,
            output: Number(row.ai_price_output) || 0,
            cacheWrite: Number(row.ai_price_cache_write) || 0,
            cacheRead: Number(row.ai_price_cache_read) || 0,
            request: Number(row.ai_price_request) || 0,
            multiplier: row.ai_multiplier === undefined || row.ai_multiplier === null
              ? 1
              : Number(row.ai_multiplier) || 0,
            /*
             * 旧 chat 资源的计费返回形状必须与 1.32.2 完全一致（9 键），
             * 避免旧客户端/测试对 deepEqual 敏感；非对话类型与按单位模式
             * 才带上单位字段。
             */
            ...(modelType !== 'chat' || normalizeBillingMode(row.ai_billing_mode) === 'per_unit'
              ? {
                  unit,
                  unitSize,
                  unitPrice: Number(row.ai_billing_unit_price) || 0,
                }
              : {}),
            configured: Boolean(row.ai_pricing_configured),
          },
        };
      })()
    : null;
  /*
   * 1.34.0：TTS 资源迁移状态只读计算——不可迁移（缺 provider/地址/Key、
   * 结构非法、未发布的 volc-tts/speaker、无 audio-speech 端点）时前端据此
   * 显示“需要重新保存”，公开请求返回 502 tts_resource_needs_resave。
   */
  if (ai && ai.modelType === 'tts') {
    const reasons = ttsResaveReasons(ai, {
      rawTypeConfig: row.ai_type_config,
      rawEndpoints: row.ai_endpoints,
    });
    ai.ttsResave = reasons.length
      ? { needed: true, reasons, message: AI_TTS_RESAVE_MESSAGE }
      : { needed: false, reasons: [], message: '' };
  }
  /* W2-D4：TVBox 资源的 EPG / 台标模板；其他类型不返回该字段。 */
  const tvbox = row.kind === 'tvbox_json'
    ? {
        epgTemplate: row.tvbox_epg_template || '',
        logoTemplate: row.tvbox_logo_template || '',
      }
    : null;
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    kind,
    ruleType: kind === 'rules' ? row.rule_type || 'proxy' : '',
    behavior: row.behavior,
    format: row.format,
    interval: Number(row.interval),
    description: row.description,
    content: row.content,
    sourceUrl: row.source_url || '',
    sourceAutoUpdate: row.source_auto_update === undefined ? true : Boolean(row.source_auto_update),
    sourceInterval: Number(row.source_interval) || 21600,
    sourceSyncedAt: row.source_synced_at || '',
    sourceCheckedAt: row.source_checked_at || '',
    sourceError: row.source_error || '',
    ai,
    tvbox,
    accessToken: row.access_token || '',
    enabled: Boolean(row.enabled),
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listResourceRows({ withContent = true } = {}) {
  const cols = withContent
    ? '*'
    : 'id, slug, name, kind, rule_type, behavior, format, interval, description, access_token, enabled, revision, source_url, source_auto_update, source_interval, source_synced_at, source_checked_at, source_error, ai_protocol, ai_endpoints, ai_base_url, ai_model, ai_model_type, ai_capabilities, ai_type_config, ai_limits, ai_auth, ai_key, ai_allow_private, ai_thinking_policy, ai_price_input, ai_price_output, ai_price_cache_write, ai_price_cache_read, ai_price_request, ai_multiplier, ai_pricing_configured, ai_billing_mode, ai_billing_expression, ai_billing_unit, ai_billing_unit_size, ai_billing_unit_price, ai_budget, ai_key_strategy, tvbox_epg_template, tvbox_logo_template, created_at, updated_at, length(content) AS content_length';
  return db.prepare(`SELECT ${cols} FROM resources ORDER BY updated_at DESC, id DESC`).all();
}

export function listResourcesByKind(kind) {
  return db
    .prepare('SELECT * FROM resources WHERE kind = ? ORDER BY id ASC')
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
         ai_protocol, ai_endpoints, ai_base_url, ai_model,
         ai_model_type, ai_capabilities, ai_type_config, ai_limits,
         ai_auth, ai_key, ai_allow_private,
         ai_thinking_policy, ai_price_input, ai_price_output, ai_price_cache_write,
         ai_price_cache_read, ai_price_request, ai_multiplier, ai_pricing_configured,
         ai_billing_mode, ai_billing_expression, ai_billing_unit, ai_billing_unit_size,
         ai_billing_unit_price, ai_budget, ai_key_strategy,
         access_token, enabled, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?, '',
               ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?, ?, ?, ?,
               ?, ?, 1, ?, ?)`
    )
    .run(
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
      ai.protocol || '',
      JSON.stringify(Array.isArray(ai.endpoints) && ai.endpoints.length ? ai.endpoints : []),
      ai.baseUrl || '',
      ai.model || '',
      aiModelType,
      resource.kind === 'ai_model'
        ? JSON.stringify(Array.isArray(ai.capabilities) ? ai.capabilities : [])
        : '[]',
      resource.kind === 'ai_model'
        ? JSON.stringify(isPlainObject(ai.typeConfig) ? ai.typeConfig : {})
        : '{}',
      resource.kind === 'ai_model'
        ? JSON.stringify(isPlainObject(ai.limits) ? ai.limits : {})
        : '{}',
      resource.kind === 'ai_model' ? normalizeAiAuthMode(ai.auth) : ai.auth || '',
      resource.aiKeyCipher || '',
      ai.allowPrivate ? 1 : 0,
      ai.thinkingPolicy || 'auto',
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
      resource.kind === 'ai_model' ? serializeAiBudget(ai.budget) : '',
      ai.keyStrategy === 'first' ? 'first' : 'rotate',
      resource.accessToken || null,
      resource.enabled ? 1 : 0,
      now,
      now
    );
  return findResourceById(result.lastInsertRowid);
}

export function updateResource(id, resource, { resetSourceSync = false } = {}) {
  const now = new Date().toISOString();
  if (resetSourceSync) {
    db.prepare(
      `UPDATE resources SET source_synced_at = NULL, source_checked_at = NULL, source_error = ''
       WHERE id = ?`
    ).run(Number(id));
  }
  /*
   * AI 密钥列只在显式传入 aiKeyCipher 时改写。普通保存（例如切换启停）
   * 不会把已保存的密钥清空；需要清除时应传 null。
   */
  const ai = resource.ai || {};
  const pricing = ai.pricing || {};
  let aiKeyCipher = resource.aiKeyCipher;
  if (aiKeyCipher === undefined) {
    aiKeyCipher = db.prepare('SELECT ai_key FROM resources WHERE id = ?').get(Number(id))?.ai_key || '';
  }
  // D8 预算/策略同样只在 AI 资源提交了值或显式保留时写入；普通旧调用不丢配置。
  const existingAiBudget =
    ai.budget === undefined
      ? db.prepare('SELECT ai_budget FROM resources WHERE id = ?').get(Number(id))?.ai_budget || ''
      : serializeAiBudget(ai.budget);
  const existingKeyStrategy =
    ai.keyStrategy === undefined
      ? db.prepare('SELECT ai_key_strategy FROM resources WHERE id = ?').get(Number(id))?.ai_key_strategy || 'rotate'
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
    ai.limits === undefined
      ? db
          .prepare(
            'SELECT ai_model_type, ai_capabilities, ai_type_config, ai_limits FROM resources WHERE id = ?'
          )
          .get(Number(id)) || {}
      : {};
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
            : parseAiCapabilities(existingAiTypeColumns.ai_capabilities)
        )
      : '[]';
  const nextTypeConfig =
    resource.kind === 'ai_model'
      ? JSON.stringify(
          ai.typeConfig === undefined
            ? parseAiJsonObject(existingAiTypeColumns.ai_type_config)
            : isPlainObject(ai.typeConfig)
              ? ai.typeConfig
              : {}
        )
      : '{}';
  const nextLimits =
    resource.kind === 'ai_model'
      ? JSON.stringify(
          ai.limits === undefined
            ? parseAiJsonObject(existingAiTypeColumns.ai_limits)
            : isPlainObject(ai.limits)
              ? ai.limits
              : {}
        )
      : '{}';
  const nextBillingUnit = serializeAiBillingUnit(pricing, nextModelType || 'chat');
  const nextBillingUnitSize = serializeAiBillingUnitSize(
    pricing,
    nextModelType || 'chat',
    nextBillingUnit
  );
  db.prepare(
    `UPDATE resources SET
      slug = ?, name = ?, kind = ?, rule_type = ?, behavior = ?, format = ?, interval = ?,
      description = ?, content = ?, source_url = ?, source_auto_update = ?, source_interval = ?,
      ai_protocol = ?, ai_endpoints = ?, ai_base_url = ?, ai_model = ?,
      ai_model_type = ?, ai_capabilities = ?, ai_type_config = ?, ai_limits = ?,
      ai_auth = ?, ai_key = ?,
      ai_allow_private = ?, ai_thinking_policy = ?,
      ai_price_input = ?, ai_price_output = ?, ai_price_cache_write = ?, ai_price_cache_read = ?,
      ai_price_request = ?, ai_multiplier = ?, ai_pricing_configured = ?,
      ai_billing_mode = ?, ai_billing_expression = ?, ai_billing_unit = ?,
      ai_billing_unit_size = ?, ai_billing_unit_price = ?, ai_budget = ?, ai_key_strategy = ?,
      access_token = ?, enabled = ?,
      revision = revision + 1, updated_at = ?
     WHERE id = ?`
  ).run(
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
    ai.protocol || '',
    JSON.stringify(Array.isArray(ai.endpoints) && ai.endpoints.length ? ai.endpoints : []),
    ai.baseUrl || '',
    ai.model || '',
    nextModelType,
    nextCapabilities,
    nextTypeConfig,
    nextLimits,
    resource.kind === 'ai_model' ? normalizeAiAuthMode(ai.auth) : ai.auth || '',
    aiKeyCipher || '',
    ai.allowPrivate ? 1 : 0,
    ai.thinkingPolicy || 'auto',
    Number(pricing.input) || 0,
    Number(pricing.output) || 0,
    Number(pricing.cacheWrite) || 0,
    Number(pricing.cacheRead) || 0,
    Number(pricing.request) || 0,
    pricing.multiplier === undefined ? 1 : Number(pricing.multiplier) || 0,
    pricing.configured ? 1 : 0,
    normalizeBillingMode(pricing.mode),
    typeof pricing.expression === 'string' ? pricing.expression : '',
    nextBillingUnit,
    nextBillingUnitSize,
    Number(pricing.unitPrice) || 0,
    existingAiBudget,
    existingKeyStrategy,
    resource.accessToken || null,
    resource.enabled ? 1 : 0,
    now,
    Number(id)
  );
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
      `UPDATE resources SET ai_budget = ?, revision = revision + 1, updated_at = ? WHERE id = ?`
    )
    .run(serialized, now, Number(id));
  return result.changes > 0 ? findResourceById(id) : null;
}

/** D8：只更新上游 key 策略（rotate / first）。 */
export function updateResourceAiKeyStrategy(id, strategy) {
  const value = strategy === 'first' ? 'first' : 'rotate';
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE resources SET ai_key_strategy = ?, revision = revision + 1, updated_at = ? WHERE id = ?`
  ).run(value, now, Number(id));
  return findResourceById(id);
}

/** W2-D4：只更新 TVBox EPG / 台标模板，不触碰内容或其他字段。 */
export function updateResourceTvboxTemplates(id, { epgTemplate = '', logoTemplate = '' } = {}) {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `UPDATE resources SET tvbox_epg_template = ?, tvbox_logo_template = ?,
         revision = revision + 1, updated_at = ? WHERE id = ?`
    )
    .run(String(epgTemplate || ''), String(logoTemplate || ''), now, Number(id));
  return result.changes > 0 ? findResourceById(id) : null;
}

/* ------------------------------------------------------------------ */
/* 第三方来源自动更新                                                  */
/* ------------------------------------------------------------------ */

/** 列出到期的自动更新资源；只取同步所需的元信息，不加载内容。 */
export function listResourcesDueForSync({ now = Date.now(), limit = 5 } = {}) {
  const rows = db
    .prepare(
      `SELECT id, source_url, source_interval, source_checked_at, created_at
         FROM resources
        WHERE source_url <> '' AND source_auto_update = 1 AND enabled = 1`
    )
    .all();
  const due = [];
  for (const row of rows) {
    const interval = Math.max(300, Number(row.source_interval) || 21600);
    const checked = Date.parse(row.source_checked_at || row.created_at || '') || 0;
    if (now - checked >= interval * 1000) {
      due.push({ id: Number(row.id), lastCheckedAt: checked });
    }
  }
  due.sort((a, b) => a.lastCheckedAt - b.lastCheckedAt);
  return due.slice(0, Math.max(1, limit)).map((item) => item.id);
}

/**
 * 应用一次成功的来源同步。内容未变化时只刷新检查时间，不增加 revision，
 * 避免客户端和编辑器因为每次轮询都产生“已更新”。
 * 返回 { changed, skipped }；skipped 表示同步期间资源被手动修改或删除。
 */
export function applyResourceSync(id, expectedRevision, content) {
  const current = findResourceById(id);
  if (!current) return { changed: false, skipped: 'deleted' };
  if (current.revision !== expectedRevision) {
    return { changed: false, skipped: 'modified' };
  }

  const now = new Date().toISOString();
  if (current.content === content) {
    db.prepare(
      `UPDATE resources
          SET source_checked_at = ?, source_synced_at = ?, source_error = ''
        WHERE id = ?`
    ).run(now, now, Number(id));
    return { changed: false, skipped: '' };
  }

  const result = db
    .prepare(
      `UPDATE resources SET
        content = ?, source_checked_at = ?, source_synced_at = ?, source_error = '',
        revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ?`
    )
    .run(content, now, now, now, Number(id), expectedRevision);
  if (!result.changes) return { changed: false, skipped: 'modified' };
  // W2-D4：定时/手动从来源拉取的新内容同样立即使直播频道缓存失效。
  if (current.kind === 'tvbox_json') {
    db.prepare('DELETE FROM tvbox_live_channels WHERE resource_id = ?').run(Number(id));
  }
  return { changed: true, skipped: '' };
}

export function markResourceSyncChecked(id) {
  const now = new Date().toISOString();
  db.prepare('UPDATE resources SET source_checked_at = ? WHERE id = ?').run(now, Number(id));
}

export function recordResourceSyncFailure(id, message, expectedRevision = null) {
  const now = new Date().toISOString();
  const sql =
    expectedRevision === null
      ? 'UPDATE resources SET source_checked_at = ?, source_error = ? WHERE id = ?'
      : 'UPDATE resources SET source_checked_at = ?, source_error = ? WHERE id = ? AND revision = ?';
  const params =
    expectedRevision === null
      ? [now, String(message || '同步失败').slice(0, 500), Number(id)]
      : [now, String(message || '同步失败').slice(0, 500), Number(id), expectedRevision];
  db.prepare(sql).run(...params);
}
