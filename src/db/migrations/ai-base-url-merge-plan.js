import { db } from '../connection.js';
import { ensureUnique, slugifyName } from '../../shared/slug.js';
import { isPlainObject } from '../../shared/object.js';
import {
  aiModelMirror,
  aiModelMirrorEndpoints,
  aiModelRows,
  normalizeAiModelEntry,
} from '../../shared/ai/models.js';
import { normalizeAiAuthMode, normalizeAiModelType } from '../../shared/ai/protocol/index.js';
import {
  normalizeBillingMode,
  parseAiCapabilities,
  parseAiJsonObject,
  serializeAiBillingUnit,
  serializeAiBillingUnitSize,
} from '../ai-mapping.js';

/*
 * AI 资源合并的纯规划/归一（2.6.0 方案 2）：base URL 规范化、模型行去重与
 * mapping 冲突消解、集群镜像与 slug 规划。数据库写入与事务见 ai-base-url-merge.js。
 */

export function trimText(value) {
  return typeof value === 'string' ? value.trim() : String(value ?? '').trim();
}

/**
 * 规范化 base URL：trim、去末尾 `/`、host 小写；无效/非 http(s)/带 userinfo 返回 null。
 * 查询串原样保留在身份中（base URL 通常无查询串），片段不参与。
 */
export function normalizeAiBaseUrl(value) {
  const text = trimText(value);
  if (!text) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname || url.username || url.password) return null;
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host.toLowerCase()}${path}${url.search || ''}`;
}

export function hostOf(baseUrl) {
  try {
    return new URL(baseUrl).host.toLowerCase();
  } catch {
    return '';
  }
}

function firstNonEmpty(rows, column) {
  for (const row of rows) {
    const value = trimText(row[column]);
    if (value) return value;
  }
  return '';
}

function parseAiModelsColumn(row) {
  const raw = String(row.ai_models ?? '').trim();
  if (raw) {
    try {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) return list;
    } catch {
      /* 损坏值按 ai_model 单行回退，与读取层一致 */
    }
  }
  return [];
}

function modelRowsOf(row) {
  return aiModelRows({
    models: parseAiModelsColumn(row),
    modelType: row.ai_model_type || '',
    model: row.ai_model || '',
  });
}

function configuredPricing(value) {
  return isPlainObject(value) && value.configured === true;
}

function hasKeys(value) {
  return isPlainObject(value) && Object.keys(value).length > 0;
}

function sourceEndpointsOf(row) {
  // 行端点优先；行内为空时取原资源的有效端点（含资源级回退），避免合并丢端点。
  return row.endpoints.length ? row.endpoints : row.effectiveEndpoints;
}

/* --------------------------- 模型合并 --------------------------- */

function collectModelRow(entries, order, resource, row) {
  const model = trimText(row.model);
  if (!model) return;
  const type = normalizeAiModelType(row.effectiveType);
  const key = `${model}\u0000${type}`;
  let entry = entries.get(key);
  if (!entry) {
    entry = {
      key,
      model,
      type,
      mappings: [],
      mappingSet: new Set(),
      enabled: false,
      endpoints: [],
      pricing: null,
      pricingFallback: null,
      budget: null,
      owners: [],
    };
    entries.set(key, entry);
    order.push(entry);
  }
  entry.owners.push(Number(resource.id));
  entry.enabled = entry.enabled || row.enabled;
  for (const mapping of row.mappings) {
    if (entry.mappingSet.has(mapping)) continue;
    entry.mappingSet.add(mapping);
    entry.mappings.push(mapping);
  }
  if (!entry.endpoints.length) {
    const endpoints = sourceEndpointsOf(row);
    if (endpoints.length) entry.endpoints = endpoints.map((item) => ({ ...item }));
  }
  if (!entry.pricing && configuredPricing(row.pricing)) {
    entry.pricing = { ...row.pricing };
  }
  if (!entry.pricingFallback && hasKeys(row.pricing)) {
    entry.pricingFallback = { ...row.pricing };
  }
  if (!entry.budget && hasKeys(row.budget)) entry.budget = { ...row.budget };
}

/**
 * mapping 按资源内唯一（跨全部模型，trim 后、区分大小写）消解：不同上游模型
 * 同名对外名会让客户端 model 命中多行；保留第一处，后续行丢弃该对外名并记录，
 * 不改名。跨类型同名同样按上游模型冲突处理（与资源校验契约一致）。
 */
function resolveMappingConflicts(order, conflicts) {
  const claimed = new Map();
  for (const entry of order) {
    const kept = [];
    for (const mapping of entry.mappings) {
      const owner = claimed.get(mapping);
      if (owner === undefined) {
        claimed.set(mapping, entry.key);
        kept.push(mapping);
        continue;
      }
      if (owner === entry.key) {
        kept.push(mapping);
        continue;
      }
      conflicts.push({
        type: entry.type,
        mapping,
        kept: owner,
        dropped: entry.key,
        resourceId: entry.owners[0],
      });
    }
    if (!kept.length && entry.mappings.length) {
      // 映射不能为空（读取层会回退 [model]）；保留原第一项并标记未消解，不改名。
      kept.push(entry.mappings[0]);
      conflicts.push({
        type: entry.type,
        mapping: entry.mappings[0],
        kept: claimed.get(entry.mappings[0]) || '',
        dropped: entry.key,
        resourceId: entry.owners[0],
        unresolved: true,
      });
    }
    entry.mappings = kept;
  }
}

export function mergeAiModelRows(resources) {
  const entries = new Map();
  const order = [];
  for (const resource of resources) {
    for (const row of modelRowsOf(resource)) {
      collectModelRow(entries, order, resource, row);
    }
  }
  const conflicts = [];
  resolveMappingConflicts(order, conflicts);
  const models = order.map((entry) =>
    normalizeAiModelEntry({
      model: entry.model,
      mappings: entry.mappings,
      enabled: entry.enabled,
      type: entry.type,
      endpoints: entry.endpoints,
      ...(entry.pricing ? { pricing: entry.pricing } : {}),
      ...(!entry.pricing && entry.pricingFallback ? { pricing: entry.pricingFallback } : {}),
      ...(entry.budget ? { budget: entry.budget } : {}),
    }),
  );
  return {
    models,
    conflicts,
    rowKeys: new Set(models.map((row) => `${row.model}\u0000${row.type}`)),
  };
}

/* --------------------------- 集群规划 --------------------------- */

function mirrorPricing(row, modelType) {
  const source = row || {};
  const pricing = { unit: source.ai_billing_unit, unitSize: source.ai_billing_unit_size };
  const unit = serializeAiBillingUnit(pricing, modelType);
  return {
    input: Number(source.ai_price_input) || 0,
    output: Number(source.ai_price_output) || 0,
    cacheWrite: Number(source.ai_price_cache_write) || 0,
    cacheRead: Number(source.ai_price_cache_read) || 0,
    request: Number(source.ai_price_request) || 0,
    multiplier:
      source.ai_multiplier === undefined || source.ai_multiplier === null
        ? 1
        : Number(source.ai_multiplier) || 0,
    configured: Number(source.ai_pricing_configured) ? 1 : 0,
    mode: normalizeBillingMode(source.ai_billing_mode),
    expression:
      typeof source.ai_billing_expression === 'string' ? source.ai_billing_expression : '',
    unit,
    unitSize: serializeAiBillingUnitSize(pricing, modelType, unit),
  };
}

function collectCapabilities(resources) {
  const out = [];
  const seen = new Set();
  for (const row of resources) {
    for (const capability of parseAiCapabilities(row.ai_capabilities)) {
      if (seen.has(capability)) continue;
      seen.add(capability);
      out.push(capability);
    }
  }
  return out;
}

function firstJsonObject(resources, column) {
  for (const row of resources) {
    const value = parseAiJsonObject(row[column]);
    if (Object.keys(value).length) return JSON.stringify(value);
  }
  return '{}';
}

export function buildClusterPlan(resources, keys, slug, baseUrl) {
  const { models, conflicts, rowKeys } = mergeAiModelRows(resources);
  const host = hostOf(baseUrl);
  const modelType =
    firstNonEmpty(resources, 'ai_model_type') ||
    (models.length ? normalizeAiModelType(models[0].type) : 'chat');
  const protocol = firstNonEmpty(resources, 'ai_protocol');
  const auth = normalizeAiAuthMode(firstNonEmpty(resources, 'ai_auth'));
  const pricingRow = resources.find((row) => Number(row.ai_pricing_configured) === 1);
  const pricing = mirrorPricing(pricingRow, modelType);
  const aiModel = aiModelMirror({ models });
  const endpoints = aiModelMirrorEndpoints({ models, modelType, protocol });
  const budget = firstNonEmpty(resources, 'ai_budget');
  const thinkingPolicy = firstNonEmpty(resources, 'ai_thinking_policy') || 'auto';
  return {
    slug,
    baseUrl,
    host,
    name: `AI 集群 · ${host}`,
    description: `由 ${resources.length} 个旧 AI 资源合并（按规范化 base URL 分组）；旧资源已归档。`,
    enabled: resources.some((row) => Number(row.enabled) !== 0),
    models,
    rowKeys,
    conflicts,
    keys,
    keyCipher: keys.length ? keys[0].key_cipher : '',
    modelType,
    protocol,
    auth,
    pricing,
    aiModel,
    endpoints,
    capabilities: collectCapabilities(resources),
    typeConfig: firstJsonObject(resources, 'ai_type_config'),
    limits: firstJsonObject(resources, 'ai_limits'),
    budget,
    thinkingPolicy,
    allowPrivate: resources.some((row) => Number(row.ai_allow_private) === 1) ? 1 : 0,
  };
}

/* --------------------------- 数据库读写 --------------------------- */

function slugAvailable(slug, planned) {
  if (planned.has(slug)) return true;
  if (db.prepare('SELECT 1 AS found FROM resources WHERE slug = ?').get(slug)) return true;
  return Boolean(db.prepare('SELECT 1 AS found FROM aggregates WHERE slug = ?').get(slug));
}

export function allocateClusterSlug(host, planned) {
  const hostSlug = slugifyName(host);
  const base = hostSlug ? `${hostSlug}-ai` : 'ai-cluster';
  return ensureUnique(base, (candidate) => slugAvailable(candidate, planned), { maxLength: 56 });
}
