import { aiModelRows } from '../../../shared/ai/models.js';
import { budgetHasConfig } from '../../../shared/ai/budget-config.js';

function pricingModeValue(pricing) {
  const mode = pricing?.mode;
  if (mode === 'per_request' || mode === 'per_unit' || mode === 'expression') return mode;
  return 'usage';
}

function pricingState(pricing) {
  return {
    mode: pricingModeValue(pricing),
    expression: typeof pricing?.expression === 'string' ? pricing.expression : '',
    input: Number(pricing?.input) || 0,
    output: Number(pricing?.output) || 0,
    cacheWrite: Number(pricing?.cacheWrite) || 0,
    cacheRead: Number(pricing?.cacheRead) || 0,
    request: Number(pricing?.request) || 0,
    multiplier: pricing?.multiplier === undefined ? 1 : Number(pricing?.multiplier) || 0,
    unit: typeof pricing?.unit === 'string' ? pricing.unit : '',
    unitSize: Number(pricing?.unitSize) || 0,
    unitPrice: Number(pricing?.unitPrice) || 0,
    configured: Boolean(pricing?.configured),
  };
}

function stringList(value) {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

/*
 * 端点类型列表：真实端点对象取 type；旧测试/旧数据里的字符串端点按类型名处理。
 * 去重不区分大小写并保留首次顺序，避免多行并集重复。
 */
function endpointTypeList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const type = typeof item === 'string' ? item.trim() : String(item?.type ?? '').trim();
    if (!type || seen.has(type.toLowerCase())) continue;
    seen.add(type.toLowerCase());
    out.push(type);
  }
  return out;
}

/* 行端点类型：优先原始行端点；旧行没有行端点时取读取回退的 effective 端点。 */
function aiModelEndpointTypes(row) {
  const raw = endpointTypeList(row.endpoints);
  return raw.length ? raw : endpointTypeList(row.effectiveEndpoints);
}

/* 审计状态里的模型列表：上游名/对外名/启用/类型与有效类型/原始行端点/是否计费，
   不含密钥与价格明细。 */
function aiModelsState(ai, auditPlainObject) {
  void auditPlainObject;
  return aiModelRows(ai).map((row) => ({
    model: row.model,
    mappings: [...row.mappings],
    enabled: row.enabled,
    type: row.type,
    effectiveType: row.effectiveType,
    endpoints: aiModelEndpointTypes(row),
    pricing: { configured: row.pricing?.configured === true },
    // 模型预算本轮只保存/版本/审计，不执行；这里只标记是否配置，不展示金额。
    budget: {
      enabled: row.budget?.enabled === true,
      configured: budgetHasConfig(row.budget),
    },
  }));
}

/* 顶层端点摘要 = 所有行端点的类型并集（旧单模型与镜像端点等价）。 */
function aiEndpointTypes(ai) {
  const rows = aiModelRows(ai);
  if (!rows.length) return endpointTypeList(ai.endpoints);
  return endpointTypeList(rows.flatMap((row) => row.effectiveEndpoints));
}

function resourceAiState(ai, { auditPlainObject, normalizeAiModelType }) {
  return {
    protocol: String(ai.protocol || ''),
    baseUrl: String(ai.baseUrl || ''),
    model: String(ai.model || ''),
    models: aiModelsState(ai, auditPlainObject),
    modelType: normalizeAiModelType(ai.modelType),
    capabilities: stringList(ai.capabilities),
    typeConfig: auditPlainObject(ai.typeConfig),
    limits: auditPlainObject(ai.limits),
    auth: String(ai.auth || ''),
    thinkingPolicy: String(ai.thinkingPolicy || ''),
    allowPrivate: Boolean(ai.allowPrivate),
    endpoints: aiEndpointTypes(ai),
    pricing: pricingState(ai.pricing),
    hasKey: Boolean(ai.hasKey),
  };
}

export function resourceState(resource, deps) {
  const source = resource || {};
  const ai = source.ai && typeof source.ai === 'object' ? source.ai : null;
  return {
    id: Number(source.id) || null,
    name: String(source.name || ''),
    slug: String(source.slug || ''),
    kind: String(source.kind || ''),
    ruleType: String(source.ruleType || ''),
    behavior: String(source.behavior || ''),
    format: String(source.format || ''),
    enabled: Boolean(source.enabled),
    descriptionLength: String(source.description || '').length,
    interval: Number(source.interval) || 0,
    sourceUrl: String(source.sourceUrl || ''),
    sourceAutoUpdate: source.sourceAutoUpdate !== false,
    sourceInterval: Number(source.sourceInterval) || 0,
    accessToken: String(source.accessToken || ''),
    content: String(source.content || ''),
    contentBytes: Buffer.byteLength(String(source.content || ''), 'utf8'),
    ai: ai ? resourceAiState(ai, deps) : null,
  };
}

export function versionContent(version, { bytes, sourceHost, previousVersionNo } = {}) {
  if (!version || typeof version !== 'object') {
    const content = { bytes: Number(bytes) || 0, bytesDelta: 0 };
    if (sourceHost) content.sourceHost = sourceHost;
    return content;
  }
  const summary = version.summary && typeof version.summary === 'object' ? version.summary : {};
  const content = {
    bytes: Number(version.contentBytes) || Number(bytes) || 0,
  };
  if (summary.bytesDelta !== undefined && Number.isFinite(Number(summary.bytesDelta))) {
    content.bytesDelta = Number(summary.bytesDelta);
  }
  if (version.contentHash) content.hash = String(version.contentHash);
  if (version.versionNo) content.versionNo = Number(version.versionNo);
  const previous =
    previousVersionNo !== undefined
      ? Number(previousVersionNo)
      : version.versionNo > 1
        ? Number(version.versionNo) - 1
        : undefined;
  if (previous > 0) content.previousVersionNo = previous;
  if (Array.isArray(summary.changedFields)) content.changedFields = summary.changedFields;
  for (const key of ['added', 'removed', 'modified']) {
    if (summary[key] !== undefined) content[key] = Number(summary[key]);
  }
  if (summary.truncated === true) content.truncated = true;
  if (sourceHost) content.sourceHost = sourceHost;
  return content;
}

export function pushResourceCommonSnapshot(
  changes,
  state,
  side,
  { includeDescription = false } = {},
) {
  changes.push({ field: 'name', label: '名称', type: 'text', [side]: state.name });
  changes.push({ field: 'slug', label: '公开路径', type: 'text', [side]: state.slug });
  changes.push({ field: 'kind', label: '类型', type: 'enum', [side]: state.kind });
  if (state.kind === 'rules') {
    changes.push({ field: 'ruleType', label: '规则子类型', type: 'enum', [side]: state.ruleType });
    changes.push({ field: 'behavior', label: '规则行为', type: 'enum', [side]: state.behavior });
    changes.push({ field: 'format', label: '输出格式', type: 'enum', [side]: state.format });
  }
  changes.push({ field: 'enabled', label: '启用状态', type: 'bool', [side]: state.enabled });
  if (includeDescription) {
    changes.push({
      field: 'description',
      label: '描述',
      type: 'length',
      [side]: state.descriptionLength,
    });
    changes.push({ field: 'interval', label: '更新间隔', type: 'number', [side]: state.interval });
  }
}
