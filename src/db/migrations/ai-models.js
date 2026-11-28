import { db, dbLogger, LOG_MODULE } from '../connection.js';
import { errText, moduleLogger } from '../../infra/logger.js';
import { isPlainObject } from '../../shared/object.js';
import {
  normalizeAiModelEntry,
  aiModelMirror,
  aiModelMirrorEndpoints,
} from '../../shared/ai/models.js';
import {
  aiDefaultBillingUnit,
  aiDefaultBillingUnitSize,
  normalizeAiBillingUnit,
  normalizeAiModelType,
} from '../../shared/ai/protocol/index.js';
import { parseAiEndpointList } from '../ai-mapping.js';

/*
 * AI 多模型 P1a（2026-11-26 契约）：模型=上游模型、映射=对外名。
 *
 * 启动时把旧数据幂等转换为新形状：
 * - ai_models 为空/空数组 → [{ model: ai_model, mappings: [ai_model], enabled: true }]；
 * - 非空数组中的旧条目（含 upstream 或 mappings 非数组）→
 *   model = trim(upstream) || trim(旧 model)，mappings = unique([旧 model, ...已有 mappings])；
 *   保留 enabled/type/endpoints/pricing，丢弃 upstream/capabilities/typeConfig；
 * - 旧资源级 ai_endpoints 复制到首行（仅首行无端点时），端点缺 name 按内置短名补齐；
 * - 旧资源级 configured=true 的 pricing 复制到被转换且无行覆盖的行；
 * - ai_model 镜像 = 首启用行首映射；ai_endpoints 镜像 = 首启用行端点；
 * - 损坏 JSON 不覆盖（读取层回退 ai_model）；重复启动幂等；失败记 warn 不阻塞启动。
 */

function trimText(value) {
  return typeof value === 'string' ? value.trim() : String(value ?? '').trim();
}

function normalizeMappings(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  const seen = new Set();
  for (const item of input) {
    const name = trimText(item);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

function legacyPricingOf(row) {
  if (!row.ai_pricing_configured) return null;
  const modelType = normalizeAiModelType(row.ai_model_type || 'chat');
  const fallbackUnit = aiDefaultBillingUnit(modelType);
  const unit = normalizeAiBillingUnit(row.ai_billing_unit, fallbackUnit);
  const unitSize = Number(row.ai_billing_unit_size);
  const mode = ['usage', 'per_request', 'per_unit', 'expression'].includes(row.ai_billing_mode)
    ? row.ai_billing_mode
    : 'usage';
  return {
    mode,
    expression: typeof row.ai_billing_expression === 'string' ? row.ai_billing_expression : '',
    input: Number(row.ai_price_input) || 0,
    output: Number(row.ai_price_output) || 0,
    cacheWrite: Number(row.ai_price_cache_write) || 0,
    cacheRead: Number(row.ai_price_cache_read) || 0,
    request: Number(row.ai_price_request) || 0,
    multiplier:
      row.ai_multiplier === undefined || row.ai_multiplier === null
        ? 1
        : Number(row.ai_multiplier) || 0,
    unit,
    unitSize:
      Number.isSafeInteger(unitSize) && unitSize > 0
        ? unitSize
        : aiDefaultBillingUnitSize(modelType, unit),
    unitPrice: Number(row.ai_billing_unit_price) || 0,
    configured: true,
  };
}

function normalizeEndpoints(value) {
  return parseAiEndpointList(
    Array.isArray(value) ? JSON.stringify(value) : typeof value === 'string' ? value : '',
  );
}

function convertEntry(entry) {
  const source = isPlainObject(entry) ? entry : {};
  const oldModel = trimText(source.model);
  const upstream = trimText(source.upstream);
  const existingMappings = normalizeMappings(source.mappings);
  const mappings = existingMappings.length
    ? normalizeMappings([oldModel, ...existingMappings])
    : oldModel
      ? [oldModel]
      : [];
  const converted = {
    ...source,
    model: upstream || oldModel,
    mappings,
    enabled: source.enabled !== false,
    type: trimText(source.type).toLowerCase(),
    endpoints: normalizeEndpoints(source.endpoints),
  };
  delete converted.upstream;
  delete converted.capabilities;
  delete converted.typeConfig;
  if (!isPlainObject(converted.pricing) || !Object.keys(converted.pricing).length) {
    delete converted.pricing;
  }
  return normalizeAiModelEntry(converted);
}

function needsConversion(entry) {
  if (!isPlainObject(entry)) return true;
  if (Object.hasOwn(entry, 'upstream')) return true;
  return !Array.isArray(entry.mappings);
}

function attachLegacyEndpoints(list, legacyEndpoints) {
  if (!legacyEndpoints.length) return false;
  const first = normalizeAiModelEntry(list[0]);
  if (first.endpoints.length) return false;
  list[0] = { ...list[0], endpoints: legacyEndpoints.map((item) => ({ ...item })) };
  return true;
}

function attachLegacyPricing(list, legacyPricing, convertedIndexes) {
  if (!legacyPricing || !convertedIndexes.length) return false;
  let changed = false;
  for (const index of convertedIndexes) {
    const row = list[index];
    if (!isPlainObject(row)) continue;
    const pricing = isPlainObject(row.pricing) ? row.pricing : {};
    if (pricing.configured === true) continue;
    row.pricing = { ...legacyPricing };
    changed = true;
  }
  return changed;
}

function migrateRow(row) {
  const raw = String(row.ai_models ?? '').trim();
  let list = null;
  if (raw) {
    try {
      list = JSON.parse(raw);
    } catch {
      // 损坏值不覆盖，读取层回退 ai_model。
      return null;
    }
    if (!Array.isArray(list) || !list.length) list = null;
  }
  const legacyPricing = legacyPricingOf(row);
  let changed = false;
  let convertedIndexes = [];
  if (!list) {
    const model = String(row.ai_model ?? '').trim();
    if (!model) return null;
    list = [{ model, mappings: [model], enabled: true }];
    changed = true;
    convertedIndexes = [0];
  } else if (list.some(needsConversion)) {
    list = list.map((entry, index) => {
      if (!needsConversion(entry)) return entry;
      convertedIndexes.push(index);
      return convertEntry(entry);
    });
    changed = true;
  }
  if (attachLegacyEndpoints(list, normalizeEndpoints(row.ai_endpoints))) changed = true;
  if (attachLegacyPricing(list, legacyPricing, convertedIndexes)) changed = true;
  if (!changed) return null;
  const ai = { models: list, modelType: row.ai_model_type || 'chat' };
  return {
    aiModels: JSON.stringify(list.map((item) => normalizeAiModelEntry(item))),
    aiModel: aiModelMirror(ai),
    aiEndpoints: JSON.stringify(aiModelMirrorEndpoints(ai)),
  };
}

export function migrateAiModels({ logger = dbLogger } = {}) {
  let rows;
  try {
    rows = db
      .prepare(
        `SELECT id, ai_model, ai_models, ai_endpoints, ai_model_type,
                ai_billing_mode, ai_billing_expression, ai_billing_unit, ai_billing_unit_size,
                ai_billing_unit_price, ai_price_input, ai_price_output, ai_price_cache_write,
                ai_price_cache_read, ai_price_request, ai_multiplier, ai_pricing_configured
           FROM resources WHERE kind = ?`,
      )
      .all('ai_model');
  } catch (error) {
    moduleLogger(LOG_MODULE, logger).warn('AI 模型列表回填跳过', { error: errText(error) });
    return;
  }
  const update = db.prepare(
    'UPDATE resources SET ai_models = ?, ai_model = ?, ai_endpoints = ? WHERE id = ?',
  );
  let migrated = 0;
  for (const row of rows) {
    const next = migrateRow(row);
    if (!next) continue;
    update.run(next.aiModels, next.aiModel, next.aiEndpoints, row.id);
    migrated += 1;
  }
  if (migrated) {
    moduleLogger(LOG_MODULE, logger).info('已把 AI 模型列表迁移为模型/映射结构', { migrated });
  }
}
