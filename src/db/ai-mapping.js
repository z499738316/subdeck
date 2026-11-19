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
} from '../shared/ai/protocol/index.js';
import { parseAiBudget } from '../shared/ai/budget-config.js';

/**
 * 解析 ai_endpoints 列。老数据或损坏的 JSON 都按旧 protocol 派生默认端点，
 * 保证升级后现有模型继续可用；写回时由 normalizeAiModelConfig 重新校验。
 */
export function parseAiEndpointList(value) {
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
  return Number.isSafeInteger(size) && size > 0 ? size : aiDefaultBillingUnitSize(modelType, unit);
}

function aiRowDerivedFields(row, aiProtocol) {
  const endpoints = parseAiEndpoints(row.ai_endpoints, aiProtocol);
  const storedType = String(row.ai_model_type || '').trim();
  // 类型为空时按端点语义 / 模型名兜底推断，不写库；迁移会在启动时回填。
  const modelType = storedType
    ? normalizeAiModelType(storedType)
    : inferAiModelType({ endpoints, model: row.ai_model || '' });
  const storedUnit = String(row.ai_billing_unit || '').trim();
  const defaultUnit = aiDefaultBillingUnit(modelType);
  const unit = aiBillingUnitCompatible(modelType, storedUnit) ? storedUnit : defaultUnit;
  const storedUnitSize = Number(row.ai_billing_unit_size);
  const unitSize =
    Number.isSafeInteger(storedUnitSize) && storedUnitSize > 0
      ? storedUnitSize
      : aiDefaultBillingUnitSize(modelType, unit);
  return { endpoints, modelType, unit, unitSize };
}

function aiRowFields(row, aiProtocol, { endpoints, modelType, unit, unitSize }) {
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
      expression: typeof row.ai_billing_expression === 'string' ? row.ai_billing_expression : '',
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
      multiplier:
        row.ai_multiplier === undefined || row.ai_multiplier === null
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
}

export function rowToResource(row) {
  if (!row) return null;
  // 未执行迁移的旧测试库/旧行也按新类型读取。
  const kind = row.kind === 'mihomo_rules' ? 'rules' : row.kind;
  const aiProtocol = row.ai_protocol || 'anthropic';
  const ai =
    row.kind === 'ai_model'
      ? aiRowFields(row, aiProtocol, aiRowDerivedFields(row, aiProtocol))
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
  const tvbox =
    row.kind === 'tvbox_json'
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

export {
  parseAiCapabilities,
  parseAiJsonObject,
  isPlainObject,
  serializeAiModelType,
  normalizeBillingMode,
  serializeAiBillingUnit,
  serializeAiBillingUnitSize,
};
