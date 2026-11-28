import {
  AI_CAPABILITY_INFO,
  aiEndpointInfo,
  aiEndpointSemantic,
  aiSceneInfo,
  normalizeAiModelType,
  normalizeAiScene,
  aiModelTypeInfo,
} from '../../../shared/ai/protocol/index.js';

const BILLING_MODE_LABELS = {
  usage: '按量',
  per_request: '按次',
  per_unit: '按单位',
  expression: '表达式',
};

/** P2 的 6 种计量单位；用于审计值中文化。 */
const AI_PRICING_UNIT_LABELS = {
  tokens: 'tokens',
  characters: '字符',
  audio_seconds: '音频秒',
  images: '张',
  video_seconds: '视频秒',
  requests: '请求（次）',
};

function billingModeLabel(value) {
  return BILLING_MODE_LABELS[value] || BILLING_MODE_LABELS.usage;
}

const AI_TYPE_CONFIG_KEY_LABELS = {
  dimensions: '向量维度',
  maxInputTokens: '最大输入 tokens',
  maxDocuments: '最大文档数',
  voices: '音色',
  formats: '支持格式',
  sampleRates: '采样率',
  strictVoices: '严格音色',
  languages: '支持语言',
  diarization: '说话人分离',
  timestamps: '时间戳',
  sizes: '尺寸',
  maxImages: '最大图片数',
  durations: '时长（秒）',
  categories: '审核分类',
};

const AI_LIMITS_KEY_LABELS = {
  contextWindow: '上下文窗口',
  maxOutputTokens: '最大输出 tokens',
};

/** 审计快照里的 JSON 对象字段：只保留普通对象并深拷贝，避免引用外部可变值。 */
function auditPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  try {
    const cloned = JSON.parse(JSON.stringify(value));
    return cloned && typeof cloned === 'object' && !Array.isArray(cloned) ? cloned : {};
  } catch {
    return {};
  }
}

/** 类型配置/通用限制在审计里用中文键值文本展示，空对象返回空串。 */
function aiConfigDetailText(value, labels) {
  const object = auditPlainObject(value);
  const parts = [];
  for (const key of Object.keys(object)) {
    const item = object[key];
    if (item === undefined || item === null) continue;
    let text;
    if (Array.isArray(item)) text = item.map((entry) => String(entry)).join(' / ');
    else if (typeof item === 'boolean') text = item ? '是' : '否';
    else if (typeof item === 'object') text = JSON.stringify(item);
    else text = String(item);
    if (!text) continue;
    parts.push(`${labels[key] || key}：${text}`);
  }
  return parts.join('；');
}

function aiModelTypeLabel(value) {
  const info = aiModelTypeInfo(value);
  return info ? info.label : normalizeAiModelType(value);
}

function aiCapabilityLabelList(values) {
  if (!Array.isArray(values)) return [];
  return values.map((item) => AI_CAPABILITY_INFO[item]?.label || String(item));
}

function hasMultipleModels(models) {
  // 单行多映射也属于模型列表变化，必须展示；有模型行即视为需要快照。
  return Array.isArray(models) && models.length > 0;
}

/* 端点类型短标签：内置/可识别类型用目录短名（Chat/Responses…），其余用原始类型名。 */
function endpointTypeLabels(values) {
  if (!Array.isArray(values)) return [];
  const out = [];
  const seen = new Set();
  for (const value of values) {
    const type = String(value ?? '').trim();
    if (!type || seen.has(type.toLowerCase())) continue;
    seen.add(type.toLowerCase());
    out.push(aiEndpointInfo(aiEndpointSemantic({ type }) || type)?.short || type);
  }
  return out;
}

/* 模型列表最小展示：数量 + 上游名 + 对外名 + 行端点类型 + 停用标记 + 行价状态；
   超长只展示前 10 条。端点类型沿用 state 的端点类型列表，不新增重复审计行。 */
function aiModelsSummary(models) {
  if (!Array.isArray(models) || !models.length) return '';
  const parts = models.map((row) => {
    const name = String(row?.model || '未命名').slice(0, 80);
    const mappings = Array.isArray(row?.mappings)
      ? row.mappings.map((mapping) => String(mapping)).filter(Boolean)
      : [name].filter(Boolean);
    let label = mappings.length ? `${name} → ${mappings.join('/')}` : name;
    const types = endpointTypeLabels(row?.endpoints);
    if (types.length) label += `（${types.join('/')}）`;
    if (row?.enabled === false) label += '（停用）';
    label += row?.pricing?.configured === true ? '（行价）' : '（未计费）';
    if (row?.budget?.configured === true) label += '（预算）';
    return label;
  });
  const shown = parts.slice(0, 10).join('、');
  const suffix = parts.length > 10 ? ' 等' : '';
  return `${models.length} 个：${shown}${suffix}`;
}

function aiSceneLabel(value) {
  const info = aiSceneInfo(value);
  return info ? info.label : normalizeAiScene(value);
}

function pushAiModelsSnapshot(changes, ai, side) {
  if (!hasMultipleModels(ai.models)) return;
  changes.push({
    field: 'ai.models',
    label: '模型列表',
    type: 'text',
    [side]: aiModelsSummary(ai.models),
  });
}

function pushAiConnectionSnapshot(changes, ai, side, { maskUrl }) {
  changes.push({ field: 'ai.protocol', label: '协议', type: 'enum', [side]: ai.protocol });
  if (ai.baseUrl) {
    changes.push({
      field: 'ai.baseUrl',
      label: '接口地址',
      type: 'url',
      [side]: maskUrl(ai.baseUrl),
    });
  }
  changes.push({ field: 'ai.model', label: '模型', type: 'text', [side]: ai.model });
  pushAiModelsSnapshot(changes, ai, side);
  changes.push({
    field: 'ai.modelType',
    label: '模型类型',
    type: 'enum',
    [side]: aiModelTypeLabel(ai.modelType),
  });
  if (ai.capabilities.length) {
    changes.push({
      field: 'ai.capabilities',
      label: '能力',
      type: 'list',
      [side]: aiCapabilityLabelList(ai.capabilities),
    });
  }
  const typeConfigText = aiConfigDetailText(ai.typeConfig, AI_TYPE_CONFIG_KEY_LABELS);
  if (typeConfigText) {
    changes.push({
      field: 'ai.typeConfig',
      label: '类型专属配置',
      type: 'text',
      [side]: typeConfigText,
    });
  }
  const limitsText = aiConfigDetailText(ai.limits, AI_LIMITS_KEY_LABELS);
  if (limitsText) {
    changes.push({ field: 'ai.limits', label: '通用限制', type: 'text', [side]: limitsText });
  }
  changes.push({ field: 'ai.auth', label: '鉴权方式', type: 'enum', [side]: ai.auth });
  changes.push({
    field: 'ai.thinkingPolicy',
    label: '思考策略',
    type: 'enum',
    [side]: ai.thinkingPolicy,
  });
  changes.push({
    field: 'ai.allowPrivate',
    label: '允许内网',
    type: 'bool',
    [side]: ai.allowPrivate,
  });
  if (ai.endpoints.length) {
    changes.push({ field: 'ai.endpoints', label: '端点类型', type: 'list', [side]: ai.endpoints });
  }
}

function pushAiUsagePricingSnapshot(changes, ai, side) {
  changes.push({
    field: 'ai.pricing.mode',
    label: '计费方式',
    type: 'enum',
    [side]: billingModeLabel(ai.pricing.mode),
  });
  if (ai.pricing.expression) {
    changes.push({
      field: 'ai.pricing.expression',
      label: '计费表达式',
      type: 'code',
      [side]: ai.pricing.expression,
    });
  }
  changes.push({
    field: 'ai.pricing.input',
    label: '输入价格',
    type: 'number',
    [side]: ai.pricing.input,
  });
  changes.push({
    field: 'ai.pricing.output',
    label: '输出价格',
    type: 'number',
    [side]: ai.pricing.output,
  });
  changes.push({
    field: 'ai.pricing.cacheWrite',
    label: '缓存写入价格',
    type: 'number',
    [side]: ai.pricing.cacheWrite,
  });
  changes.push({
    field: 'ai.pricing.cacheRead',
    label: '缓存读取价格',
    type: 'number',
    [side]: ai.pricing.cacheRead,
  });
  changes.push({
    field: 'ai.pricing.request',
    label: '每次请求价格',
    type: 'number',
    [side]: ai.pricing.request,
  });
  changes.push({
    field: 'ai.pricing.multiplier',
    label: '计费倍率',
    type: 'number',
    [side]: ai.pricing.multiplier,
  });
}

function pushAiUnitPricingSnapshot(changes, ai, side) {
  // P2 按单位计费字段：本段仅透传展示，未配置时不产生审计行。
  if (ai.pricing.unit) {
    changes.push({
      field: 'ai.pricing.unit',
      label: '计费单位',
      type: 'enum',
      [side]: AI_PRICING_UNIT_LABELS[ai.pricing.unit] || ai.pricing.unit,
    });
  }
  if (ai.pricing.unitSize) {
    changes.push({
      field: 'ai.pricing.unitSize',
      label: '单位数量',
      type: 'number',
      [side]: ai.pricing.unitSize,
    });
  }
  if (ai.pricing.unitPrice) {
    changes.push({
      field: 'ai.pricing.unitPrice',
      label: '单位单价',
      type: 'number',
      [side]: ai.pricing.unitPrice,
    });
  }
  changes.push({
    field: 'ai.pricing.configured',
    label: '启用计费',
    type: 'bool',
    [side]: ai.pricing.configured,
  });
}

function pushAiIdentityChanges(changes, before, after, deps) {
  const { pushValue, pushUrlChange, listChange } = deps;
  pushValue(changes, {
    field: 'ai.protocol',
    label: '协议',
    type: 'enum',
    from: before.protocol,
    to: after.protocol,
  });
  pushUrlChange(changes, {
    field: 'ai.baseUrl',
    label: '接口地址',
    beforeRaw: before.baseUrl,
    afterRaw: after.baseUrl,
  });
  pushValue(changes, { field: 'ai.model', label: '模型', from: before.model, to: after.model });
  if (hasMultipleModels(before.models) || hasMultipleModels(after.models)) {
    pushValue(changes, {
      field: 'ai.models',
      label: '模型列表',
      type: 'text',
      from: aiModelsSummary(before.models),
      to: aiModelsSummary(after.models),
    });
  }
  pushValue(changes, {
    field: 'ai.modelType',
    label: '模型类型',
    type: 'enum',
    from: aiModelTypeLabel(before.modelType),
    to: aiModelTypeLabel(after.modelType),
  });
  listChange(changes, {
    field: 'ai.capabilities',
    label: '能力',
    before: aiCapabilityLabelList(before.capabilities),
    after: aiCapabilityLabelList(after.capabilities),
  });
  pushValue(changes, {
    field: 'ai.typeConfig',
    label: '类型专属配置',
    from: aiConfigDetailText(before.typeConfig, AI_TYPE_CONFIG_KEY_LABELS),
    to: aiConfigDetailText(after.typeConfig, AI_TYPE_CONFIG_KEY_LABELS),
  });
  pushValue(changes, {
    field: 'ai.limits',
    label: '通用限制',
    from: aiConfigDetailText(before.limits, AI_LIMITS_KEY_LABELS),
    to: aiConfigDetailText(after.limits, AI_LIMITS_KEY_LABELS),
  });
}

function pushAiPolicyChanges(changes, before, after, { pushValue, listChange }) {
  pushValue(changes, {
    field: 'ai.auth',
    label: '鉴权方式',
    type: 'enum',
    from: before.auth,
    to: after.auth,
  });
  pushValue(changes, {
    field: 'ai.thinkingPolicy',
    label: '思考策略',
    type: 'enum',
    from: before.thinkingPolicy,
    to: after.thinkingPolicy,
  });
  pushValue(changes, {
    field: 'ai.allowPrivate',
    label: '允许内网',
    type: 'bool',
    from: before.allowPrivate,
    to: after.allowPrivate,
  });
  listChange(changes, {
    field: 'ai.endpoints',
    label: '端点类型',
    before: before.endpoints,
    after: after.endpoints,
  });
}

function pushAiUsagePricingChanges(changes, before, after, { pushValue }) {
  pushValue(changes, {
    field: 'ai.pricing.mode',
    label: '计费方式',
    type: 'enum',
    from: billingModeLabel(before.pricing.mode),
    to: billingModeLabel(after.pricing.mode),
  });
  pushValue(changes, {
    field: 'ai.pricing.expression',
    label: '计费表达式',
    type: 'code',
    from: before.pricing.expression,
    to: after.pricing.expression,
  });
  const pricingFields = [
    ['input', '输入价格'],
    ['output', '输出价格'],
    ['cacheWrite', '缓存写入价格'],
    ['cacheRead', '缓存读取价格'],
    ['request', '每次请求价格'],
    ['multiplier', '计费倍率'],
  ];
  for (const [key, label] of pricingFields) {
    pushValue(changes, {
      field: `ai.pricing.${key}`,
      label,
      type: 'number',
      from: before.pricing[key],
      to: after.pricing[key],
    });
  }
}

function pushAiUnitPricingChanges(changes, before, after, { pushValue }) {
  pushValue(changes, {
    field: 'ai.pricing.unit',
    label: '计费单位',
    type: 'enum',
    from: AI_PRICING_UNIT_LABELS[before.pricing.unit] || before.pricing.unit || '',
    to: AI_PRICING_UNIT_LABELS[after.pricing.unit] || after.pricing.unit || '',
  });
  pushValue(changes, {
    field: 'ai.pricing.unitSize',
    label: '单位数量',
    type: 'number',
    from: before.pricing.unitSize,
    to: after.pricing.unitSize,
  });
  pushValue(changes, {
    field: 'ai.pricing.unitPrice',
    label: '单位单价',
    type: 'number',
    from: before.pricing.unitPrice,
    to: after.pricing.unitPrice,
  });
  pushValue(changes, {
    field: 'ai.pricing.configured',
    label: '启用计费',
    type: 'bool',
    from: before.pricing.configured,
    to: after.pricing.configured,
  });
}

export function createAiAudit(deps) {
  const { pushSecret } = deps;
  function pushAiSnapshot(changes, ai, side, { keyStatus } = {}) {
    if (!ai) return;
    pushAiConnectionSnapshot(changes, ai, side, deps);
    pushAiUsagePricingSnapshot(changes, ai, side);
    pushAiUnitPricingSnapshot(changes, ai, side);
    if (keyStatus) pushSecret(changes, { field: 'ai.apiKey', label: 'AI 密钥', change: keyStatus });
  }
  function pushAiChanges(changes, before, after, { aiKeyStatus } = {}) {
    if (!before || !after) return;
    pushAiIdentityChanges(changes, before, after, deps);
    pushAiPolicyChanges(changes, before, after, deps);
    pushAiUsagePricingChanges(changes, before, after, deps);
    pushAiUnitPricingChanges(changes, before, after, deps);
    pushSecret(changes, { field: 'ai.apiKey', label: 'AI 密钥', change: aiKeyStatus });
  }
  return { auditPlainObject, pushAiSnapshot, pushAiChanges, aiSceneLabel };
}
