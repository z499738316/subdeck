import net from 'node:net';
import {
  AI_AUTH_MODES,
  AI_CAPABILITY_INFO,
  AI_ENDPOINT_MAX,
  AI_ENDPOINT_METHODS,
  AI_ENDPOINT_TYPES,
  AI_MODEL_CAPABILITIES,
  AI_MODEL_TYPES,
  aiCapabilityInfo,
  aiBillingUnitCompatible,
  aiDefaultBillingUnit,
  aiDefaultBillingUnitSize,
  aiEndpointCompatibleWithModelType,
  aiEndpointInfo,
  aiEndpointProtocol,
  aiEndpointSemantic,
  aiModelTypeAllowsMultipleEndpoints,
  aiModelTypeInfo,
  defaultAiEndpoints,
  defaultAiEndpointsForModelType,
  normalizeAiAuthMode,
  normalizeAiBillingUnit,
  normalizeAiEndpointType,
} from './ai-protocol.js';
import { findResourceBySlug } from './db.js';
import { HttpError } from './errors.js';
import {
  ExpressionError,
  isValidBillingMode,
  validateExpression,
} from './ai-pricing.js';
import { normalizeAiBudget } from './ai-budget-config.js';
import {
  LEGADO_BOOK_SOURCE_CONTENT_TYPE,
  LEGADO_BOOK_SOURCE_KIND,
  parseBookSourceDocument,
  stringifyBookSources,
} from './legado.js';
import {
  LEGADO_RULE_CONTENT_TYPE,
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
  RULE_TYPE_PROXY,
  RULE_TYPES,
  isLegadoRuleType,
  legadoRuleLabel,
  normalizeRuleType,
  parseLegadoRuleDocument,
  stringifyLegadoRules,
} from './legado-rules.js';
import { analyzeProxyRules, normalizeRuleProviderYaml } from './proxy-rules.js';
import {
  OPML_CONTENT_TYPE,
  OPML_KIND,
  normalizeOpmlContent,
  opmlStats,
  renderOpmlXml,
} from './opml.js';
import {
  collectTvboxWarnings,
  isBlockedHostname,
  isPrivateIp,
  normalizeTvboxMultiRepoUrls,
  parseTvboxJson,
  resolveRelativeTvboxUrls,
} from './tvbox.js';
import { applyTvboxTemplates } from './tvbox-templates.js';

export const KINDS = [
  'rules',
  'tvbox_json',
  LEGADO_BOOK_SOURCE_KIND,
  OPML_KIND,
  'raw',
  'ai_model',
];

export {
  RULE_TYPES,
  RULE_TYPE_PROXY,
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
  normalizeRuleType,
};

/* AI 模型计费（1.26.0）：价格单位元 / 百万 tokens，倍率为无单位系数。 */
const AI_PRICE_MAX = 1_000_000;
const AI_PRICE_MAX_DECIMALS = 6;
const AI_MULTIPLIER_MAX = 100;
const AI_MULTIPLIER_MAX_DECIMALS = 4;
const AI_UNIT_SIZE_MAX = 1_000_000_000;
const AI_UNIT_SIZE_MAX_DECIMALS = 0;

/** 校验单个计费数字；空白返回 fallback，非法返回可读错误。 */
function normalizeAiBillingNumber(raw, { label, max, maxDecimals, fallback }) {
  if (raw === undefined || raw === null) return { value: fallback };
  const text = String(raw).trim();
  if (!text) return { value: fallback };
  if (/[eE]/.test(text)) return { error: `${label}不支持科学计数法` };
  if (/^-/.test(text)) return { error: `${label}不能为负数` };
  // 仅接受半角十进制数字；全角数字、逗号、正号、多个小数点都归为数字错误。
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) {
    return { error: `${label}请输入半角数字，例如 2 或 0.5` };
  }
  const value = Number(text);
  if (!Number.isFinite(value)) {
    return { error: `${label}请输入半角数字，例如 2 或 0.5` };
  }
  if (value > max) {
    return { error: `${label}不能超过 ${max.toLocaleString('en-US')}` };
  }
  // 小数位按去掉末尾无意义 0 后的有效位数计算（2.5000000 视为 2.5）。
  const fraction = text.includes('.') ? text.split('.')[1] : '';
  if (fraction.replace(/0+$/, '').length > maxDecimals) {
    return { error: `${label}最多 ${maxDecimals} 位小数` };
  }
  return { value };
}

function aiBillingFlag(raw, fallback) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase();
    if (text === 'false' || text === '0' || text === 'off') return false;
    if (text === 'true' || text === '1' || text === 'on') return true;
  }
  return Boolean(raw);
}

/**
 * 归一化 AI 模型计费配置。
 * - 计费对象可放在 ai.pricing 下，也兼容平铺在 ai 上；
 * - 未提交整个计费对象时保留旧值（普通资源更新不会清空计费）；
 * - mode / expression 未提交时保留旧值，显式空串清空表达式；
 * - 非空表达式无论是否启用计费、无论当前模式都会做语法与安全校验；
 * - 空白价格按 0、空白倍率按 1；
 * - enabled / configured 是显式开关，不因填写价格自动开启。
 */
function normalizeAiPricing(rawAi, existingAi, { validate = true, modelType = 'chat' } = {}) {
  const existing = existingAi?.pricing || {};
  const raw = rawAi && typeof rawAi === 'object' ? rawAi : {};
  const nested = raw.pricing && typeof raw.pricing === 'object' ? raw.pricing : null;
  const flatKeys = [
    'inputPrice', 'outputPrice', 'cacheWritePrice', 'cacheReadPrice',
    'requestPrice', 'request', 'multiplier',
    'unit', 'billingUnit', 'unitSize', 'billingUnitSize', 'unitPrice', 'billingUnitPrice',
    'input', 'output', 'cacheWrite', 'cacheRead', 'enabled', 'configured',
    'mode', 'billingMode', 'expression', 'billingExpression',
  ];
  const hasFlat = flatKeys.some((key) => raw[key] !== undefined);
  const source = nested || (hasFlat ? raw : null);

  const defaultUnit = aiDefaultBillingUnit(modelType);
  const existingUnit = normalizeAiBillingUnit(existing.unit, defaultUnit);
  const compatibleExistingUnit = aiBillingUnitCompatible(modelType, existingUnit)
    ? existingUnit
    : defaultUnit;
  const fallback = {
    mode: isValidBillingMode(existing.mode) ? existing.mode : 'usage',
    expression: typeof existing.expression === 'string' ? existing.expression : '',
    input: Number(existing.input) || 0,
    output: Number(existing.output) || 0,
    cacheWrite: Number(existing.cacheWrite) || 0,
    cacheRead: Number(existing.cacheRead) || 0,
    request: Number(existing.request) || 0,
    multiplier: existing.multiplier === undefined ? 1 : Number(existing.multiplier) || 0,
    unit: compatibleExistingUnit,
    unitSize:
      Number.isSafeInteger(Number(existing.unitSize)) && Number(existing.unitSize) > 0
        ? Number(existing.unitSize)
        : aiDefaultBillingUnitSize(modelType, compatibleExistingUnit),
    unitPrice: Number(existing.unitPrice) || 0,
    configured: Boolean(existing.configured),
  };
  // chat 不开放按单位：旧值异常时回退按量，避免非法模式继续传播。
  if (modelType === 'chat' && fallback.mode === 'per_unit') fallback.mode = 'usage';

  if (!source) return { errors: [], errorDetails: [], warnings: [], value: fallback };
  if (!validate) return { errors: [], errorDetails: [], warnings: [], value: fallback };

  const errors = [];
  const errorDetails = [];
  const warnings = [];
  const pick = (keys, defaultValue) => {
    for (const key of keys) {
      if (source[key] !== undefined) return source[key];
    }
    return defaultValue;
  };
  const addError = (message, field, extra = {}) => {
    errors.push(message);
    errorDetails.push({ field, message, ...extra });
  };

  const rawMode = pick(['mode', 'billingMode'], undefined);
  let mode = fallback.mode;
  if (rawMode !== undefined) {
    const text = typeof rawMode === 'string' ? rawMode.trim() : '';
    if (!isValidBillingMode(text)) {
      addError(
        '计费方式必须是 usage / per_request / per_unit / expression 之一',
        'ai.pricing.mode'
      );
    } else if (modelType === 'chat' && text === 'per_unit') {
      addError('对话模型不支持按单位计费，请使用按量、按次或表达式', 'ai.pricing.mode');
    } else {
      mode = text;
    }
  }

  const rawExpression = pick(['expression', 'billingExpression'], undefined);
  let expression = fallback.expression;
  if (rawExpression !== undefined) {
    if (rawExpression === null) {
      expression = '';
    } else if (typeof rawExpression !== 'string') {
      addError('计费表达式必须是字符串', 'ai.pricing.expression');
      expression = fallback.expression;
    } else {
      expression = rawExpression.trim();
    }
  }
  if (Array.from(expression).length > 2000) {
    addError('表达式不能超过 2,000 个字符', 'ai.pricing.expression', {
      index: 2000,
      length: 1,
    });
  } else if (expression) {
    try {
      // 保存校验会跑 2026–2028 固定样例向量；这些样例只用于确认表达式可求值，
      // 不是本次配置实际使用的年份，样例产生的节假日缺失提示不能进入保存响应。
      validateExpression(expression);
    } catch (error) {
      if (error instanceof ExpressionError) {
        addError(error.message, 'ai.pricing.expression', {
          index: error.index,
          length: error.length,
        });
      } else {
        addError(
          `表达式校验失败：${error instanceof Error ? error.message : '未知错误'}`,
          'ai.pricing.expression',
          { index: 0, length: 1 }
        );
      }
    }
  }

  // 单位与模型类型必须兼容；只有按单位模式才强制校验并展示字段级错误。
  const rawUnit = pick(['unit', 'billingUnit'], undefined);
  let unit = fallback.unit;
  if (rawUnit !== undefined && rawUnit !== null && String(rawUnit).trim() !== '') {
    const text = String(rawUnit).trim();
    if (mode === 'per_unit' && !aiBillingUnitCompatible(modelType, text)) {
      addError('计费单位与模型类型不兼容', 'ai.pricing.unit');
      unit = defaultUnit;
    } else if (aiBillingUnitCompatible(modelType, text)) {
      unit = text;
    } else if (mode === 'per_unit') {
      addError('计费单位与模型类型不兼容', 'ai.pricing.unit');
      unit = defaultUnit;
    }
  } else if (mode === 'per_unit' && !aiBillingUnitCompatible(modelType, unit)) {
    addError('计费单位与模型类型不兼容', 'ai.pricing.unit');
    unit = defaultUnit;
  }

  const rawUnitSize = pick(['unitSize', 'billingUnitSize'], undefined);
  let unitSize = fallback.unitSize;
  // 切换单位且未提交单位数量时，填入新单位的推荐值（与 UI 行为一致）。
  const unitChanged = rawUnit !== undefined && unit !== fallback.unit;
  if (rawUnitSize === undefined && unitChanged) {
    unitSize = aiDefaultBillingUnitSize(modelType, unit);
  }
  if (rawUnitSize !== undefined) {
    const sizeResult = normalizeAiBillingNumber(rawUnitSize, {
      label: '单位数量',
      max: AI_UNIT_SIZE_MAX,
      maxDecimals: AI_UNIT_SIZE_MAX_DECIMALS,
      fallback: aiDefaultBillingUnitSize(modelType, unit),
    });
    if (sizeResult.error) {
      addError(sizeResult.error, 'ai.pricing.unitSize');
    } else if (!Number.isSafeInteger(sizeResult.value) || sizeResult.value < 1) {
      addError('单位数量必须是大于 0 的整数', 'ai.pricing.unitSize');
    } else {
      unitSize = sizeResult.value;
    }
  }

  const fields = [
    ['input', ['inputPrice', 'input'], '输入价格', AI_PRICE_MAX, AI_PRICE_MAX_DECIMALS],
    ['output', ['outputPrice', 'output'], '输出价格', AI_PRICE_MAX, AI_PRICE_MAX_DECIMALS],
    ['cacheWrite', ['cacheWritePrice', 'cacheWrite'], '缓存写入价格', AI_PRICE_MAX, AI_PRICE_MAX_DECIMALS],
    ['cacheRead', ['cacheReadPrice', 'cacheRead'], '缓存读取价格', AI_PRICE_MAX, AI_PRICE_MAX_DECIMALS],
    ['request', ['requestPrice', 'request'], '每次请求价格', AI_PRICE_MAX, AI_PRICE_MAX_DECIMALS],
    ['unitPrice', ['unitPrice', 'billingUnitPrice'], '单位价格', AI_PRICE_MAX, AI_PRICE_MAX_DECIMALS],
    ['multiplier', ['multiplier'], '倍率', AI_MULTIPLIER_MAX, AI_MULTIPLIER_MAX_DECIMALS],
  ];
  const pricing = { ...fallback, mode, expression, unit, unitSize };
  for (const [key, aliases, label, max, maxDecimals] of fields) {
    const rawValue = pick(aliases, undefined);
    if (rawValue === undefined) {
      // 未提交的字段保留旧值；显式空白才按 0 / 1。
      pricing[key] = fallback[key];
      continue;
    }
    const result = normalizeAiBillingNumber(rawValue, {
      label,
      max,
      maxDecimals,
      fallback: key === 'multiplier' ? 1 : 0,
    });
    if (result.error) {
      if (key === 'unitPrice') addError(result.error, 'ai.pricing.unitPrice');
      else errors.push(result.error);
    } else {
      pricing[key] = result.value;
    }
  }
  pricing.configured = aiBillingFlag(
    pick(['enabled', 'configured'], undefined),
    fallback.configured
  );
  if (pricing.mode === 'expression' && pricing.configured && !pricing.expression) {
    addError(
      '表达式计费模式启用后必须填写表达式',
      'ai.pricing.expression'
    );
  }
  if (pricing.mode === 'per_unit' && pricing.configured && pricing.unitPrice === 0) {
    warnings.push('按单位计费已启用，但单位价格为 0，费用将始终为 0');
  }
  return { errors, errorDetails, warnings, value: pricing };
}

/**
 * 「规则」资源下的子类型。子类型同样创建后不可变更，因为公开路径不同。
 * importPrefix 对应 Legado 的导入协议（legado://import/<prefix>?src=...）。
 */
export const RULE_TYPE_INFO = {
  [RULE_TYPE_PROXY]: {
    label: '代理规则',
    short: '代理规则',
    theme: 'mihomo',
    ext: 'list',
    importPrefix: '',
    publicPath: (r) => `/rules/proxy/${r.slug}.list`,
  },
  [LEGADO_RULE_TYPE_REPLACE]: {
    label: '书源净化规则',
    short: '净化规则',
    theme: 'legado',
    ext: 'json',
    importPrefix: 'replaceRule',
    publicPath: (r) => `/rules/replacerule/${r.slug}.json`,
  },
  [LEGADO_RULE_TYPE_TOC]: {
    label: '书源目录规则',
    short: '目录规则',
    theme: 'legado',
    ext: 'json',
    importPrefix: 'txtTocRule',
    publicPath: (r) => `/rules/tocrule/${r.slug}.json`,
  },
};

export function resourcePublicPath(resource) {
  if (resource?.kind === 'rules') {
    const info = RULE_TYPE_INFO[normalizeRuleType(resource.ruleType)] || RULE_TYPE_INFO[RULE_TYPE_PROXY];
    return info.publicPath(resource);
  }
  const info = KIND_INFO[resource?.kind];
  return info ? info.publicPath(resource) : `/raw/${resource?.slug || ''}.txt`;
}

export const KIND_INFO = {
  rules: {
    label: '规则',
    short: '规则',
    theme: 'mihomo',
    ext: 'list',
    publicPath: resourcePublicPath,
  },
  tvbox_json: {
    label: 'TVBox 源',
    short: 'TVBox',
    theme: 'tvbox',
    ext: 'json',
    publicPath: (r) => `/tvbox/${r.slug}.json`,
  },
  [LEGADO_BOOK_SOURCE_KIND]: {
    label: '书源合集',
    short: '书源',
    theme: 'book',
    ext: 'json',
    publicPath: (r) => `/booksource/${r.slug}.json`,
  },
  [OPML_KIND]: {
    label: '订阅清单',
    short: '订阅清单',
    theme: 'opml',
    ext: 'xml',
    publicPath: (r) => `/opml/${r.slug}.xml`,
  },
  raw: {
    label: '通用文件',
    short: '通用',
    theme: 'raw',
    ext: 'txt',
    publicPath: (r) => `/raw/${r.slug}.txt`,
  },
  ai_model: {
    label: 'AI 模型',
    short: 'AI 模型',
    theme: 'ai',
    ext: 'json',
    // AI 模型资源本身不对外提供内容，只作为 AI 聚合的上游。
    publicPath: () => '',
  },
};

export const AI_PROTOCOLS = ['anthropic', 'openai'];
/*
 * 可写入的鉴权方式只有 auto / none：auto 按端点协议自动选择鉴权头
 * （Anthropic → x-api-key，OpenAI 系 → Bearer），none 不发送鉴权头。
 * 常量定义在 ai-protocol，供读取、保存与版本层复用。
 */
export { AI_AUTH_MODES };
export const AI_MAX_KEY_LENGTH = 4096;
/*
 * 每个 AI 模型资源的 thinking 注入策略：
 * - auto（默认）：跟随全局阈值（env AI_THINKING_MODE / AI_THINKING_MIN_MAX_TOKENS）；
 * - always：总是给未显式提供 thinking 的请求注入 {type:"disabled"}（把思考关掉）；
 * - never：从不注入（上游拒绝 thinking.disabled、或依赖思考流的模型）。
 */
export const AI_THINKING_POLICIES = ['auto', 'always', 'never'];

export const AI_PROTOCOL_INFO = {
  anthropic: {
    label: 'Anthropic Messages',
    short: 'Anthropic',
    baseHint: 'https://api.anthropic.com',
  },
  openai: {
    label: 'OpenAI Chat Completions',
    short: 'OpenAI',
    baseHint: 'https://api.openai.com/v1',
  },
};

export const BEHAVIORS = ['classical', 'domain', 'ipcidr'];
export const FORMATS = ['text', 'yaml'];

export const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isValidSlug(slug) {
  return typeof slug === 'string' && SLUG_RE.test(slug);
}

export function normalizeInterval(value, fallback = 86400) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 60) return fallback;
  if (n > 30 * 24 * 3600) return 30 * 24 * 3600;
  return Math.round(n);
}

export const SOURCE_SYNC_DEFAULT_INTERVAL = 6 * 3600;
export const SOURCE_SYNC_MIN_INTERVAL = 5 * 60;
export const SOURCE_SYNC_MAX_INTERVAL = 30 * 24 * 3600;

export function normalizeSourceInterval(value, fallback = SOURCE_SYNC_DEFAULT_INTERVAL) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.round(Math.min(SOURCE_SYNC_MAX_INTERVAL, Math.max(SOURCE_SYNC_MIN_INTERVAL, n)));
}

/** 归一化 AI 上游接口地址；缺少协议时补 https://，去掉末尾斜杠与 hash。 */
export function normalizeAiBaseUrl(value) {
  let raw = String(value ?? '').trim();
  if (!raw) return { error: '接口地址不能为空' };
  if (raw.length > 2048) return { error: '接口地址不能超过 2048 个字符' };
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)) raw = `https://${raw}`;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { error: '接口地址不是合法的 URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: '接口地址只支持 http/https' };
  }
  if (parsed.username || parsed.password) {
    return { error: '接口地址不能包含账号密码' };
  }
  if (!parsed.hostname) return { error: '接口地址缺少域名' };

  parsed.hash = '';
  parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  let normalized = parsed.toString();
  if (!parsed.pathname && !parsed.search) normalized = normalized.replace(/\/$/, '');
  return { value: normalized, parsed };
}

/**
 * 校验单条端点路径。对齐 new-api 的 Configuration：path 可以带开头的 /，
 * 也可以写成 anthropic/v1/messages 这样的相对路径；拼接时统一补 /。
 * 不接受完整 URL、协议相对地址、查询串或 .. 段。
 */
function normalizeAiEndpointPath(value) {
  const path = String(value ?? '').trim();
  if (!path) return { error: '端点路径不能为空' };
  if (path.length > 512) return { error: '端点路径不能超过 512 个字符' };
  if (path.startsWith('//')) return { error: '端点路径不能以 // 开头' };
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)) {
    return { error: '端点路径不能包含协议' };
  }
  if (/[\u0000- \u007f]/.test(path)) {
    return { error: '端点路径不能包含空白或控制字符' };
  }
  if (path.includes('?') || path.includes('#')) {
    return { error: '端点路径不能包含查询串或锚点' };
  }
  if (path.includes('\\')) return { error: '端点路径不能包含反斜杠' };
  if (path.split('/').some((segment) => segment === '..')) {
    return { error: '端点路径不能包含 ..' };
  }
  return { value: path };
}

/**
 * 归一化端点列表。未提供 endpoints 时兼容旧客户端的 protocol 字段，
 * 按协议生成一条默认端点；显式提供空数组则报错，避免模型没有可用入口。
 * 类型名支持 new-api 的四个内置类型，也允许自定义类型；自定义类型的
 * 协议由端点路径（或类型名关键词）推导，无法推导时拒绝保存。
 */
function normalizeAiEndpoints(rawEndpoints, existingAi, legacyProtocol, modelType) {
  const errors = [];
  let list;
  if (rawEndpoints === undefined) {
    list = Array.isArray(existingAi?.endpoints) && existingAi.endpoints.length
      ? existingAi.endpoints
      : null;
  } else if (Array.isArray(rawEndpoints)) {
    list = rawEndpoints;
  } else {
    errors.push('端点配置必须是数组');
    list = [];
  }

  if (list === null) {
    const protocol = String(legacyProtocol ?? existingAi?.protocol ?? 'anthropic').trim();
    if (!AI_PROTOCOLS.includes(protocol)) {
      errors.push('未知的上游协议');
      list = defaultAiEndpointsForModelType(modelType, 'anthropic');
    } else {
      // chat 沿用 protocol（anthropic / openai）；非对话类型使用类型默认端点。
      list = defaultAiEndpointsForModelType(modelType, protocol);
    }
  } else if (!list.length) {
    errors.push('请至少添加一个端点');
  } else if (list.length > AI_ENDPOINT_MAX) {
    errors.push(`最多只能配置 ${AI_ENDPOINT_MAX} 个端点`);
  }

  const endpoints = [];
  const seen = new Set();
  for (const item of list.slice(0, AI_ENDPOINT_MAX)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push('端点配置格式不正确');
      continue;
    }
    const typeResult = normalizeAiEndpointType(item.type);
    if (typeResult.error) {
      errors.push(typeResult.error);
      continue;
    }
    const type = typeResult.value;
    const info = aiEndpointInfo(type);
    const label = info?.label || type;
    const seenKey = type.toLowerCase();
    if (seen.has(seenKey)) {
      errors.push(`端点类型「${label}」重复`);
      continue;
    }
    seen.add(seenKey);

    // 旧单厂商 volc-tts 端点只做读取归一：类型与路径都回到 audio-speech 契约。
    const legacyVolcEndpoint =
      String(item.type || '').trim().toLowerCase() === 'volc-tts';
    const pathResult = normalizeAiEndpointPath(
      legacyVolcEndpoint
        ? info?.defaultPath || '/v1/audio/speech'
        : item.path ?? info?.defaultPath ?? ''
    );
    if (pathResult.error) errors.push(`${label}：${pathResult.error}`);
    const method = String(item.method ?? info?.defaultMethod ?? 'POST')
      .trim()
      .toUpperCase();
    if (!AI_ENDPOINT_METHODS.includes(method)) {
      errors.push(`${label}：只支持 ${AI_ENDPOINT_METHODS.join(' / ')} 方法`);
    }
    const path = pathResult.value || info?.defaultPath || '';
    if (!path) continue;
    const endpoint = {
      type,
      path,
      method: AI_ENDPOINT_METHODS.includes(method)
        ? method
        : info?.defaultMethod || 'POST',
    };
    if (!aiEndpointSemantic(endpoint)) {
      errors.push(
        `端点类型「${type}」无法判断协议；请使用 ${AI_ENDPOINT_TYPES.join(' / ')} 之一，或让端点路径以 /v1/messages、/v1/chat/completions、/v1/responses、/v1/embeddings、/v1/rerank、/v1/audio/speech、/api/v3/tts/unidirectional、/v1/audio/transcriptions、/v1/images/generations、/v1/videos、/v1/moderations 等标准端点结尾`
      );
    }
    endpoints.push(endpoint);
  }

  return { errors, endpoints };
}

/*
 * 类型专属配置（typeConfig）的字段白名单与范围（见 01-requirements §F-P0-03）。
 * 只保存已定义字段，未知字段忽略；范围外的值拒绝保存并指向具体字段。
 */
const AI_TYPE_CONFIG_SPECS = {
  embedding: {
    dimensions: { kind: 'int', min: 1, max: 65536, label: '向量维度' },
    maxInputTokens: { kind: 'int', min: 1, max: 1000000, label: '最大输入 tokens' },
  },
  rerank: {
    maxDocuments: { kind: 'int', min: 1, max: 10000, label: '最大文档数' },
  },
  tts: {
    voices: { kind: 'stringList', maxItems: 100, maxLength: 64, label: '音色列表' },
    formats: {
      kind: 'enumList',
      values: ['mp3', 'opus', 'wav', 'pcm', 'flac', 'aac'],
      label: '音频格式',
    },
    sampleRates: { kind: 'intList', min: 8000, max: 48000, label: '采样率' },
    strictVoices: { kind: 'bool', label: '严格音色' },
    // 多 provider TTS 渠道配置；默认值按 provider 单独注入，旧 OpenAI 资源不补写。
    provider: {
      kind: 'select',
      values: ['openai', 'azure', 'volcengine-v1', 'volcengine-v3', 'minimax'],
      label: '上游供应商',
    },
    defaultVoice: { kind: 'text', maxLength: 128, label: '默认音色' },
    format: {
      kind: 'select',
      values: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm', 'ogg_opus'],
      label: '默认格式',
    },
    sampleRate: {
      kind: 'select',
      values: [8000, 16000, 22050, 24000, 32000, 44100, 48000],
      label: '采样率',
    },
    authMode: {
      kind: 'select',
      values: ['new-console', 'legacy'],
      label: '鉴权模式',
    },
    resourceId: {
      kind: 'text',
      maxLength: 64,
      pattern: /^[A-Za-z0-9._-]+$/,
      patternMessage: 'Resource ID 只能包含字母、数字、点、下划线、短横线，最长 64 个字符',
      label: 'Resource ID',
    },
    protocol: {
      kind: 'select',
      values: ['http-chunked', 'sse'],
      label: '协议',
    },
    cluster: {
      kind: 'text',
      maxLength: 64,
      pattern: /^[A-Za-z0-9._-]+$/,
      patternMessage: 'Cluster 只能包含字母、数字、点、下划线、短横线，最长 64 个字符',
      label: 'Cluster',
    },
    apiVersion: {
      kind: 'text',
      maxLength: 64,
      pattern: /^[A-Za-z0-9._-]+$/,
      patternMessage: 'api-version 格式应类似 2024-02-15-preview',
      label: 'API 版本',
    },
  },
  asr: {
    languages: { kind: 'stringList', maxItems: 50, maxLength: 64, label: '语言列表' },
    formats: {
      kind: 'enumList',
      values: ['mp3', 'wav', 'm4a', 'webm', 'ogg', 'flac'],
      label: '音频格式',
    },
    diarization: { kind: 'bool', label: '说话人分离' },
    timestamps: { kind: 'bool', label: '时间戳' },
  },
  image: {
    sizes: { kind: 'stringList', maxItems: 20, maxLength: 64, label: '图像尺寸' },
    maxImages: { kind: 'int', min: 1, max: 10, label: '最大图片数' },
  },
  video: {
    durations: {
      kind: 'intList',
      min: 1,
      max: 60,
      maxItems: 20,
      label: '视频时长',
    },
    sizes: { kind: 'stringList', maxItems: 20, maxLength: 64, label: '视频尺寸' },
  },
  moderation: {
    categories: { kind: 'stringList', maxItems: 20, maxLength: 64, label: '审核分类' },
  },
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const TTS_PROVIDER_FORMATS = {
  openai: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm', 'ogg_opus'],
  azure: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  'volcengine-v1': ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  'volcengine-v3': ['mp3', 'pcm', 'opus', 'ogg_opus'],
  minimax: ['mp3', 'pcm', 'flac', 'wav'],
};

/** 只有明确选择新 provider 时才补默认值，旧 OpenAI TTS 资源保持原样。 */
const TTS_PROVIDER_DEFAULTS = {
  openai: {},
  azure: { format: 'mp3', apiVersion: '2024-02-15-preview' },
  'volcengine-v1': { format: 'mp3', sampleRate: 24000, cluster: 'volcano_tts' },
  'volcengine-v3': {
    format: 'mp3',
    sampleRate: 24000,
    defaultVoice: 'zh_female_xiaohe_uranus_bigtts',
    resourceId: 'seed-tts-2.0',
    authMode: 'new-console',
    protocol: 'http-chunked',
  },
  minimax: { format: 'mp3', sampleRate: 24000 },
};

function ttsTypeConfigDefaults(source, legacyVolcTts) {
  const provider = typeof source.provider === 'string'
    ? source.provider.trim().toLowerCase()
    : '';
  if (!provider) {
    return legacyVolcTts ? { ...TTS_PROVIDER_DEFAULTS['volcengine-v3'] } : {};
  }
  return Object.hasOwn(TTS_PROVIDER_DEFAULTS, provider)
    ? { ...TTS_PROVIDER_DEFAULTS[provider] }
    : {};
}

function normalizeAiTypeConfig(
  rawTypeConfig,
  existingAi,
  modelType,
  addError,
  { legacyVolcTts = false } = {}
) {
  const field = 'ai.typeConfig';
  let source;
  if (rawTypeConfig === undefined) {
    source = existingAi?.typeConfig;
  } else {
    source = rawTypeConfig;
  }
  if (source === undefined || source === null) return {};
  if (!isPlainObject(source)) {
    addError('类型专属配置必须是 JSON 对象', field);
    return {};
  }
  let effectiveSource = source;
  if (modelType === 'tts') {
    effectiveSource = { ...source };
    const legacySpeaker =
      typeof source.speaker === 'string' ? source.speaker.trim() : '';
    if (legacyVolcTts && !effectiveSource.provider) {
      // 只存在于未发布工作区的单厂商结构：读入时归一为 provider=volcengine-v3。
      effectiveSource.provider = 'volcengine-v3';
    }
    if (
      legacyVolcTts &&
      legacySpeaker &&
      !effectiveSource.defaultVoice
    ) {
      effectiveSource.defaultVoice = legacySpeaker;
    }
  }
  const spec = Object.hasOwn(AI_TYPE_CONFIG_SPECS, modelType)
    ? AI_TYPE_CONFIG_SPECS[modelType]
    : {};
  const defaults = modelType === 'tts'
    ? ttsTypeConfigDefaults(effectiveSource, legacyVolcTts)
    : {};
  const out = {};
  for (const [key, rule] of Object.entries(spec)) {
    const value = effectiveSource[key];
    const itemField = `${field}.${key}`;
    if (value === undefined || value === null || value === '') {
      // 布尔开关缺省为关闭；其余字段只有明确选择 provider 后才补默认值，
      // 避免改写 1.33.1 的纯 OpenAI TTS 资源。
      if (rule.kind === 'bool') out[key] = false;
      else if (defaults[key] !== undefined) out[key] = defaults[key];
      continue;
    }
    if (rule.kind === 'bool') {
      if (typeof value !== 'boolean') {
        addError(`${rule.label}必须是布尔值`, itemField);
        continue;
      }
      out[key] = value;
      continue;
    }
    if (rule.kind === 'text') {
      if (typeof value !== 'string') {
        addError(`${rule.label}必须是字符串`, itemField);
        continue;
      }
      const text = value.trim();
      if (!text) {
        if (defaults[key] !== undefined) out[key] = defaults[key];
        continue;
      }
      if (Array.from(text).length > rule.maxLength) {
        addError(`${rule.label}不能超过 ${rule.maxLength} 个字符`, itemField);
        continue;
      }
      if (/[\u0000-\u001f\u007f]/.test(text)) {
        addError(`${rule.label}不能包含控制字符`, itemField);
        continue;
      }
      if (rule.pattern && !rule.pattern.test(text)) {
        addError(rule.patternMessage || `${rule.label}格式不正确`, itemField);
        continue;
      }
      out[key] = text;
      continue;
    }
    if (rule.kind === 'select') {
      const text = String(value).trim().toLowerCase();
      const picked = rule.values.find((item) => String(item) === text);
      if (picked === undefined) {
        addError(
          `${rule.label}「${text || '空值'}」不受支持；可选：${rule.values.join(' / ')}`,
          itemField
        );
        continue;
      }
      out[key] = picked;
      continue;
    }
    if (rule.kind === 'int') {
      const number = typeof value === 'number' ? value : Number(String(value).trim());
      if (!Number.isInteger(number)) {
        addError(`${rule.label}必须是整数`, itemField);
        continue;
      }
      if (number < rule.min || number > rule.max) {
        addError(`${rule.label}必须在 ${rule.min}–${rule.max} 之间`, itemField);
        continue;
      }
      out[key] = number;
      continue;
    }
    if (!Array.isArray(value)) {
      addError(`${rule.label}必须是数组`, itemField);
      continue;
    }
    if (rule.kind === 'stringList') {
      const list = [];
      const seen = new Set();
      for (const item of value) {
        if (typeof item !== 'string') {
          addError(`${rule.label}只能包含字符串`, itemField);
          continue;
        }
        const text = item.trim();
        if (!text) continue;
        if (Array.from(text).length > rule.maxLength) {
          addError(
            `${rule.label}的每一项不能超过 ${rule.maxLength} 个字符`,
            itemField
          );
          continue;
        }
        if (seen.has(text)) continue;
        seen.add(text);
        list.push(text);
      }
      if (rule.maxItems && list.length > rule.maxItems) {
        addError(`${rule.label}最多 ${rule.maxItems} 项`, itemField);
      }
      out[key] = list;
      continue;
    }
    if (rule.kind === 'enumList') {
      const list = [];
      const seen = new Set();
      for (const item of value) {
        const text = String(item ?? '').trim().toLowerCase();
        if (!rule.values.includes(text)) {
          addError(
            `${rule.label}「${text || '空值'}」不支持；可选：${rule.values.join(' / ')}`,
            itemField
          );
          continue;
        }
        if (seen.has(text)) continue;
        seen.add(text);
        list.push(text);
      }
      out[key] = list;
      continue;
    }
    if (rule.kind === 'intList') {
      const list = [];
      const seen = new Set();
      for (const item of value) {
        const number =
          typeof item === 'number' ? item : Number(String(item).trim());
        if (!Number.isInteger(number) || number < rule.min || number > rule.max) {
          addError(
            `${rule.label}「${item}」必须是 ${rule.min}–${rule.max} 的整数`,
            itemField
          );
          continue;
        }
        if (seen.has(number)) continue;
        seen.add(number);
        list.push(number);
      }
      if (rule.maxItems && list.length > rule.maxItems) {
        addError(`${rule.label}最多 ${rule.maxItems} 项`, itemField);
      }
      out[key] = list;
    }
  }
  if (
    modelType === 'tts' &&
    typeof out.provider === 'string' &&
    typeof out.format === 'string'
  ) {
    const allowed = TTS_PROVIDER_FORMATS[out.provider];
    if (allowed && !allowed.includes(out.format)) {
      addError(
        `默认格式「${out.format}」不受当前上游供应商支持；可选：${allowed.join(' / ')}`,
        `${field}.format`
      );
    }
  }
  return out;
}

function normalizeAiLimits(rawLimits, existingAi, addError) {
  const field = 'ai.limits';
  const source = rawLimits === undefined ? existingAi?.limits : rawLimits;
  if (source === undefined || source === null) return {};
  if (!isPlainObject(source)) {
    addError('通用限制必须是 JSON 对象', field);
    return {};
  }
  const out = {};
  for (const [key, value] of Object.entries(source)) {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key)) {
      addError(`通用限制的字段名「${key}」不合法`, field);
      continue;
    }
    if (value === null || value === undefined || value === '') continue;
    const number = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isInteger(number) || number < 0) {
      addError(`通用限制「${key}」必须是非负整数`, `${field}.${key}`);
      continue;
    }
    out[key] = number;
  }
  return out;
}

function normalizeAiCapabilities(rawCapabilities, existingAi, modelType, addError) {
  const field = 'ai.capabilities';
  const source =
    rawCapabilities === undefined ? existingAi?.capabilities : rawCapabilities;
  if (source === undefined || source === null) return [];
  if (!Array.isArray(source)) {
    addError('模型能力必须是数组', field);
    return [];
  }
  const list = [];
  const seen = new Set();
  for (const item of source) {
    const value = typeof item === 'string' ? item.trim() : '';
    if (!AI_MODEL_CAPABILITIES.includes(value)) {
      addError(`未知的模型能力「${value || String(item)}」`, field);
      continue;
    }
    if (seen.has(value)) continue;
    seen.add(value);
    list.push(value);
  }
  const info = aiModelTypeInfo(modelType);
  const allowed = new Set(info?.allowedCapabilities || AI_MODEL_CAPABILITIES);
  const invalid = list.filter((item) => !allowed.has(item));
  if (invalid.length) {
    // Q2：非法能力拒绝保存，不做静默过滤；旧数据保留展示，保存前要求取消。
    const labels = invalid.map((item) => aiCapabilityInfo(item)?.label || item);
    addError(
      `模型类型「${info?.label || modelType}」不支持能力：${labels.join('、')}；请取消选择后再保存`,
      field
    );
  }
  return list;
}

/** 端点与模型类型的兼容校验：非对话类型只允许 1 条且语义必须匹配。 */
function validateAiModelTypeEndpoints(modelType, endpoints, addError) {
  const info = aiModelTypeInfo(modelType);
  const label = info?.label || modelType;
  if (!aiModelTypeAllowsMultipleEndpoints(modelType) && endpoints.length > 1) {
    addError(
      `模型类型「${label}」只允许 1 个端点，请删除多余端点`,
      'ai.endpoints'
    );
  }
  const expected = (info?.allowedEndpointTypes || [])
    .map((type) => {
      const endpointInfo = aiEndpointInfo(type);
      return endpointInfo
        ? `${endpointInfo.label}（${endpointInfo.defaultPath}）`
        : type;
    })
    .join('、');
  endpoints.forEach((endpoint, index) => {
    if (aiEndpointCompatibleWithModelType(modelType, endpoint)) return;
    const semantic = aiEndpointSemantic(endpoint);
    const endpointLabel =
      aiEndpointInfo(semantic)?.label || endpoint.type || '未知端点';
    addError(
      `模型类型「${label}」不允许端点「${endpointLabel}」${
        expected ? `；请使用 ${expected}` : ''
      }`,
      `ai.endpoints.${index}`
    );
  });
}

/**
 * 校验单个 AI 模型上游的配置。
 * apiKey 为 undefined 表示“保留已保存的密钥”；clearKey 为 true 表示显式清除。
 */
export function normalizeAiModelConfig(
  input = {},
  existingAi = null,
  { requireKey = true, validatePricing = true } = {}
) {
  const errors = [];
  const warnings = [];
  const raw = input && typeof input === 'object' ? input : {};
  const errorDetails = [];
  const typeErrors = [];
  const addTypeError = (message, field) => {
    typeErrors.push(message);
    errorDetails.push({ field, message });
  };

  /*
   * 模型类型先于端点归一：端点留空时的默认值、兼容矩阵与能力白名单都依赖
   * 它。未提交时保留旧类型；新建/旧客户端未提交时默认 chat，保证 1.32.2
   * 的保存行为不变。
   */
  const rawModelType = raw.modelType ?? existingAi?.modelType;
  let modelType = 'chat';
  if (rawModelType !== undefined && rawModelType !== null && rawModelType !== '') {
    const candidate = String(rawModelType).trim().toLowerCase();
    if (!AI_MODEL_TYPES.includes(candidate)) {
      addTypeError(
        `模型类型必须是 ${AI_MODEL_TYPES.join(' / ')} 之一`,
        'ai.modelType'
      );
    } else {
      modelType = candidate;
    }
  }

  const endpointResult = normalizeAiEndpoints(
    raw.endpoints,
    existingAi,
    raw.protocol ?? existingAi?.protocol,
    modelType
  );
  errors.push(...endpointResult.errors);
  const endpoints = endpointResult.endpoints.length
    ? endpointResult.endpoints
    : defaultAiEndpointsForModelType(modelType, existingAi?.protocol);
  validateAiModelTypeEndpoints(modelType, endpoints, addTypeError);
  const protocol = aiEndpointProtocol(endpoints, existingAi?.protocol);
  const capabilities = normalizeAiCapabilities(
    raw.capabilities,
    existingAi,
    modelType,
    addTypeError
  );
  const rawEndpointList = raw.endpoints === undefined
    ? existingAi?.endpoints
    : raw.endpoints;
  const legacyVolcTts =
    Array.isArray(rawEndpointList) &&
    rawEndpointList.some(
      (item) =>
        String(item?.type || '').toLowerCase() === 'volc-tts' ||
        /\/api\/v3\/tts\/unidirectional\/?$/i.test(String(item?.path || ''))
    );
  const typeConfig = normalizeAiTypeConfig(
    raw.typeConfig,
    existingAi,
    modelType,
    addTypeError,
    { legacyVolcTts }
  );
  const limits = normalizeAiLimits(raw.limits, existingAi, addTypeError);

  const baseResult = normalizeAiBaseUrl(raw.baseUrl ?? existingAi?.baseUrl ?? '');
  if (baseResult.error) {
    errors.push(baseResult.error);
  }

  const model = String(raw.model ?? existingAi?.model ?? '').trim();
  if (!model) {
    errors.push('模型名称不能为空');
  } else if (model.length > 200) {
    errors.push('模型名称不能超过 200 个字符');
  } else if (/[\u0000-\u001f\u007f]/.test(model)) {
    errors.push('模型名称不能包含换行或控制字符');
  }

  /*
   * 可写入的鉴权方式收敛为 auto / none：旧值（x-api-key / bearer）、空值与
   * 未知值静默归一为 auto，不再报错；编辑未携带 auth 时继承当前生效值
   * （当前为 none 则保持 none）。
   */
  const auth = normalizeAiAuthMode(raw.auth, existingAi?.auth);

  let thinkingPolicy = String(raw.thinkingPolicy ?? existingAi?.thinkingPolicy ?? 'auto').trim();
  if (!AI_THINKING_POLICIES.includes(thinkingPolicy)) {
    errors.push('未知的 thinking 策略');
    thinkingPolicy = 'auto';
  }

  const allowPrivate = raw.allowPrivate === undefined
    ? Boolean(existingAi?.allowPrivate)
    : Boolean(raw.allowPrivate);
  // 测试连接只关心上游连接，计费输错不阻止测试；保存时才执行同样校验。
  const pricingResult = normalizeAiPricing(raw, existingAi, {
    validate: validatePricing,
    modelType,
  });
  errors.push(...pricingResult.errors);
  warnings.push(...pricingResult.warnings);
  errorDetails.push(...(pricingResult.errorDetails || []));
  // 类型/能力/端点/typeConfig/limits 的错误统一并回 errors，保持原有顺序。
  errors.push(...typeErrors);
  const existingHasKey = Boolean(existingAi?.hasKey);
  const clearKey = Boolean(raw.clearKey);
  const submittedKey = String(raw.apiKey ?? '').trim();

  /*
   * D8 预算与上游 key 策略：budget 未提交时保留旧值（普通保存不清空预算）；
   * 显式提交空对象/空值视为清空。只做字段级校验，不读取数据库。
   */
  let budget = existingAi?.budget || null;
  if (raw.budget !== undefined) {
    if (raw.budget === null || raw.budget === '') {
      budget = null;
    } else if (typeof raw.budget !== 'object' || Array.isArray(raw.budget)) {
      errors.push('预算配置格式不正确');
    } else {
      const budgetResult = normalizeAiBudget(raw.budget);
      errors.push(...budgetResult.errors);
      errorDetails.push(...(budgetResult.errorDetails || []));
      budget = budgetResult.value;
    }
  }
  let keyStrategy = existingAi?.keyStrategy === 'first' ? 'first' : 'rotate';
  if (raw.keyStrategy !== undefined && raw.keyStrategy !== null && raw.keyStrategy !== '') {
    const value = String(raw.keyStrategy).trim();
    if (value !== 'rotate' && value !== 'first') {
      errors.push('上游密钥策略必须是 rotate 或 first');
    } else {
      keyStrategy = value;
    }
  }

  if (clearKey && submittedKey) {
    errors.push('不能同时保存并清除 API Key');
  }
  if (submittedKey.length > AI_MAX_KEY_LENGTH) {
    errors.push(`API Key 不能超过 ${AI_MAX_KEY_LENGTH} 个字符`);
  } else if (/\s/.test(submittedKey)) {
    errors.push('API Key 不能包含空白字符');
  }

  let apiKey;
  if (auth === 'none') {
    if (submittedKey && !clearKey) {
      warnings.push('当前选择「上游不需要鉴权」，填写的 API Key 不会被使用');
    }
  } else if (clearKey) {
    errors.push('清除 API Key 前请先勾选「上游不需要鉴权」');
  } else if (submittedKey) {
    apiKey = submittedKey;
  } else if (!existingHasKey && requireKey) {
    errors.push('请填写 API Key，或勾选「上游不需要鉴权」');
  }

  if (baseResult.parsed && !allowPrivate) {
    const host = baseResult.parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (
      isBlockedHostname(host) ||
      (net.isIP(host) > 0 && isPrivateIp(host))
    ) {
      warnings.push(
        '接口地址指向本机或局域网；如需连接 Ollama、LM Studio 等服务，请开启「允许访问本机与局域网」'
      );
    }
  }

  return {
    errors,
    errorDetails,
    warnings,
    value: {
      protocol,
      endpoints,
      baseUrl: baseResult.value || '',
      model,
      modelType,
      capabilities,
      typeConfig,
      limits,
      auth,
      thinkingPolicy,
      allowPrivate,
      apiKey,
      clearKey,
      pricing: pricingResult.value,
      budget,
      keyStrategy,
    },
  };
}

/** 归一化并校验用户提交的资源字段；返回 { errors, warnings, value }。 */
export function normalizeResourceInput(input, existing = null) {
  const errors = [];
  const errorDetails = [];
  const warnings = [];

  const name = String(input.name ?? existing?.name ?? '').trim();
  let slug = String(input.slug ?? existing?.slug ?? '').trim();
  // 资源类型创建后不可变更；更新时忽略客户端传来的 kind，避免用另一种
  // 类型的校验规则绕过当前类型的校验（例如把聚合内容按 tvbox_json 校验）。
  // mihomo_rules 是 1.19 之前的旧类型名，读入时统一迁移为 rules + proxy。
  const rawKind = String(existing ? existing.kind : (input.kind ?? 'raw'));
  const kind = rawKind === 'mihomo_rules' ? 'rules' : rawKind;
  let ruleType = '';
  if (kind === 'rules') {
    // 规则子类型创建后同样不可变更，否则公开链接会随子类型改变。
    const rawRuleType = existing
      ? existing.ruleType
      : (input.ruleType ?? input.rule_type ?? RULE_TYPE_PROXY);
    ruleType = normalizeRuleType(String(rawRuleType ?? ''));
    if (!existing && rawRuleType !== undefined && rawRuleType !== null && !RULE_TYPES.includes(String(rawRuleType))) {
      warnings.push('未知的规则子类型，已使用代理规则');
    }
  }

  if (!name) errors.push('名称不能为空');
  if (name.length > 80) errors.push('名称不能超过 80 个字符');

  if (!isValidSlug(slug)) {
    errors.push('公开链接只能包含字母、数字、点、下划线和短横线，且不超过 64 个字符');
  }

  if (!KINDS.includes(kind)) errors.push('未知的资源类型');

  const rawBehavior = String(input.behavior ?? existing?.behavior ?? 'classical');
  let behavior = rawBehavior;
  if (!BEHAVIORS.includes(behavior)) behavior = 'classical';
  const rawFormat = String(input.format ?? existing?.format ?? 'text');
  let format = rawFormat;
  if (!FORMATS.includes(format)) format = 'text';
  // 规则行为/输出格式是枚举值；以前静默回退会让客户端拿到与预期不同的格式。
  // 只对代理规则提示（Legado 规则固定为 classical / text，属有意归一化）。
  if (kind === 'rules' && ruleType === RULE_TYPE_PROXY) {
    if (!BEHAVIORS.includes(rawBehavior)) {
      warnings.push(`未知的规则 behavior「${rawBehavior}」，已使用 classical`);
    }
    if (!FORMATS.includes(rawFormat)) {
      warnings.push(`未知的规则输出格式「${rawFormat}」，已使用 text`);
    }
  }

  let interval = normalizeInterval(input.interval ?? existing?.interval ?? 86400);
  const description = String(input.description ?? existing?.description ?? '').slice(0, 500);
  let content = String(input.content ?? existing?.content ?? '');
  let accessToken = String(input.accessToken ?? existing?.accessToken ?? '').trim();
  let sourceUrl = String(input.sourceUrl ?? existing?.sourceUrl ?? '').trim();
  let sourceAutoUpdate =
    input.sourceAutoUpdate === undefined
      ? existing
        ? existing.sourceAutoUpdate !== false
        : true
      : Boolean(input.sourceAutoUpdate);
  let sourceInterval = normalizeSourceInterval(
    input.sourceInterval ?? existing?.sourceInterval ?? SOURCE_SYNC_DEFAULT_INTERVAL
  );
  const enabled = input.enabled === undefined ? (existing ? existing.enabled : true) : Boolean(input.enabled);

  let ai = null;
  if (kind === 'ai_model') {
    // AI 模型资源是一份上游连接配置，不保存文本内容、来源链接或访问密钥。
    content = '';
    sourceUrl = '';
    sourceAutoUpdate = false;
    sourceInterval = SOURCE_SYNC_DEFAULT_INTERVAL;
    accessToken = '';
    behavior = 'classical';
    format = 'text';
    interval = 86400;
    const aiResult = normalizeAiModelConfig(input.ai, existing?.ai, {
      requireKey: !existing?.ai?.hasKey,
    });
    errors.push(...aiResult.errors);
    errorDetails.push(...(aiResult.errorDetails || []));
    warnings.push(...aiResult.warnings);
    ai = aiResult.value;
  }

  if (kind !== 'ai_model' && accessToken && accessToken.length < 6) {
    errors.push('访问密钥至少需要 6 个字符');
  }
  if (kind !== 'ai_model' && sourceUrl) {
    if (sourceUrl.length > 2048) {
      errors.push('来源链接不能超过 2048 个字符');
    } else {
      let parsedSource = null;
      try {
        parsedSource = new URL(sourceUrl);
      } catch {
        errors.push('来源链接不是合法的 URL');
      }
      if (parsedSource) {
        if (parsedSource.protocol !== 'http:' && parsedSource.protocol !== 'https:') {
          errors.push('来源链接只支持 http/https 地址');
        }
        if (parsedSource.username || parsedSource.password) {
          errors.push('来源链接不能包含账号密码');
        }
      }
    }
  }
  if (kind === 'tvbox_json' && content.trim()) {
    let parsed = null;
    let needsNormalize = false;
    try {
      try {
        JSON.parse(content);
      } catch {
        // 宽松解析只用于兼容字符串内未转义的控制字符与整行注释；
        // 能解析时保留用户原来的排版，不主动重写内容。
        needsNormalize = true;
      }
      parsed = parseTvboxJson(content, 'TVBox 配置');
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        errors.push('TVBox 配置必须是一个 JSON 对象');
      } else if (parsed.urls !== undefined && !Array.isArray(parsed.urls)) {
        errors.push('urls 字段必须是数组');
      } else if (Array.isArray(parsed.urls) && parsed.urls.length) {
        /*
         * 多仓索引可以直接保存为 TVBox 源；TVBox 聚合勾选该资源后，
         * 会把 urls 展开成多仓索引输出。相对子地址按来源链接解析。
         */
        const childWarnings = [];
        const urls = normalizeTvboxMultiRepoUrls(parsed.urls, {
          baseUrl: sourceUrl,
          label: `TVBox 多仓「${name}」`,
          warnings: childWarnings,
        });
        warnings.push(...childWarnings);
        if (!urls.length) {
          errors.push('TVBox 多仓中没有可用的单资源地址');
        } else {
          parsed.urls = urls;
          content = `${JSON.stringify(parsed, null, 2)}\n`;
          warnings.push(`TVBox 多仓包含 ${urls.length} 个单资源，聚合输出时会展开为 urls`);
        }
      } else {
        if (parsed.sites !== undefined && !Array.isArray(parsed.sites)) {
          errors.push('sites 字段必须是数组');
        }
        if (parsed.lives !== undefined && !Array.isArray(parsed.lives)) {
          errors.push('lives 字段必须是数组');
        }
        if (!parsed.sites && !parsed.lives) {
          warnings.push('配置中既没有 sites 也没有 lives，TVBox 客户端可能无法加载任何内容');
        }
        collectTvboxWarnings(parsed, `TVBox 配置「${name || '未命名'}」`, warnings);
        if (sourceUrl) {
          /*
           * 配置被重新托管后，客户端会以 Sub-Deck 地址解析相对路径，
           * 原站的 py/js/json/jar/logo 等文件并不在这里。保存时按来源
           * 地址转成绝对路径，公开链接和 TVBox 聚合才能正常加载。
           */
          const resolvedCount = resolveRelativeTvboxUrls(parsed, sourceUrl);
          if (resolvedCount) {
            content = `${JSON.stringify(parsed, null, 2)}\n`;
            warnings.push(
              `已将 ${resolvedCount} 个相对资源路径按来源地址转换为绝对地址`
            );
          }
        }
      }
    } catch (err) {
      errors.push(`JSON 解析失败：${err.message}`);
    }
    if (
      needsNormalize &&
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed)
    ) {
      // 原始内容无法被标准 JSON.parse 接受，保存前统一转成合法 JSON，
      // 避免公开地址继续输出带未转义控制字符的内容。
      content = `${JSON.stringify(parsed, null, 2)}\n`;
    }
  }

  if (kind === LEGADO_BOOK_SOURCE_KIND) {
    behavior = 'classical';
    format = 'text';
    interval = 86400;
    if (content.trim()) {
      try {
        const parsed = parseBookSourceDocument(
          content,
          `书源「${name || '未命名'}」`
        );
        errors.push(...parsed.errors);
        warnings.push(...parsed.warnings);
        // 统一保存为 JSON 数组，公开订阅和聚合输出可直接被 Legado 导入。
        content = stringifyBookSources(parsed.items);
      } catch (err) {
        errors.push(err.message);
      }
    }
  }

  if (kind === OPML_KIND) {
    behavior = 'classical';
    format = 'text';
    interval = 86400;
    if (content.trim()) {
      const result = normalizeOpmlContent(content, { fallbackTitle: name });
      errors.push(...result.errors);
      errorDetails.push(...(result.errorDetails || []));
      warnings.push(...result.warnings);
      if (result.value) content = result.value;
    } else if (existing) {
      // 已存在的清单被清空时拒绝保存；新建资源允许空内容以便进入编辑器。
      errors.push('订阅清单至少需要 1 个 feed');
      errorDetails.push({ field: 'feeds', message: '订阅清单至少需要 1 个 feed' });
    }
  }

  if (kind === 'rules' && isLegadoRuleType(ruleType)) {
    behavior = 'classical';
    format = 'text';
    interval = 86400;
    if (content.trim()) {
      try {
        const parsed = parseLegadoRuleDocument(content, ruleType);
        errors.push(...parsed.errors);
        warnings.push(...parsed.warnings);
        // 统一保存为带唯一 ID 的 JSON 数组，公开订阅和聚合输出可直接导入。
        content = stringifyLegadoRules(parsed.items);
      } catch (err) {
        errors.push(err.message);
      }
    }
  }

  if (kind === 'rules' && ruleType === RULE_TYPE_PROXY) {
    // 第三方 rule-provider 常直接给 YAML payload。编辑器统一保存逐行内容，
    // 输出时再按 format 生成 text / YAML，避免公开内容被二次包裹成非法 YAML。
    const yamlResult = normalizeRuleProviderYaml(content);
    if (yamlResult.converted) {
      content = yamlResult.content;
      warnings.push(`已将 YAML 规则集转换为逐行格式（${yamlResult.rules} 条规则）`);
    } else if (yamlResult.detected) {
      warnings.push('检测到 YAML 规则集，但没有解析出规则，请检查 payload / rules 列表');
    }
    const analysis = analyzeProxyRules(content, { behavior, format });
    errors.push(...analysis.errors);
    warnings.push(...analysis.warnings);
  }

  // 限制的是最终保存 / 发布的内容：YAML 规则集在归一化后可能明显变小，
  // 因此不能按原始输入长度提前拒绝。
  if (kind !== 'ai_model' && Buffer.byteLength(content, 'utf8') > 4 * 1024 * 1024) {
    errors.push('内容不能超过 4 MB');
  }

  return {
    errors,
    errorDetails,
    warnings,
    value: {
      slug,
      name,
      kind,
      ruleType,
      behavior,
      format,
      interval,
      description,
      content,
      sourceUrl,
      sourceAutoUpdate,
      sourceInterval,
      accessToken,
      enabled,
      ai,
    },
  };
}

export function splitLines(content) {
  if (!content) return [];
  return String(content).replace(/\r\n?/g, '\n').split('\n');
}

export function isRuleLine(line) {
  const t = line.trim();
  return Boolean(t) && !t.startsWith('#') && !t.startsWith('//') && !t.startsWith(';');
}

export function computeStats(resource) {
  const content = resource.content || '';
  const lines = splitLines(content);
  const stats = {
    bytes: Buffer.byteLength(content, 'utf8'),
    lines: content ? lines.length : 0,
    entries: 0,
    sites: 0,
    lives: 0,
  };

  if (resource.kind === 'ai_model') {
    const ai = resource.ai || {};
    const endpointTypes = Array.isArray(ai.endpoints) && ai.endpoints.length
      ? ai.endpoints.map((item) => item.type)
      : defaultAiEndpoints(ai.protocol).map((item) => item.type);
    return {
      ...stats,
      entries: 1,
      protocol: ai.protocol || 'anthropic',
      endpointTypes,
      model: ai.model || '',
      hasKey: Boolean(ai.hasKey),
    };
  }

  if (resource.kind === 'rules') {
    stats.ruleType = normalizeRuleType(resource.ruleType);
    if (isLegadoRuleType(stats.ruleType)) {
      try {
        const parsed = parseLegadoRuleDocument(content, stats.ruleType);
        stats.rules = parsed.stats.rules;
        stats.duplicates = parsed.stats.duplicates;
        stats.missingName = parsed.stats.missingName;
        stats.entries = parsed.stats.rules;
      } catch {
        stats.rules = 0;
        stats.entries = 0;
      }
    } else {
      stats.entries = lines.filter(isRuleLine).length;
    }
  } else if (resource.kind === 'tvbox_json') {
    try {
      const parsed = JSON.parse(content || '{}');
      if (Array.isArray(parsed.urls) && parsed.urls.length) {
        stats.multiRepo = true;
        stats.urls = parsed.urls.length;
        stats.entries = parsed.urls.length;
      } else {
        stats.sites = Array.isArray(parsed.sites) ? parsed.sites.length : 0;
        stats.lives = Array.isArray(parsed.lives) ? parsed.lives.length : 0;
        stats.entries = stats.sites + stats.lives;
      }
    } catch {
      stats.entries = 0;
    }
  } else if (resource.kind === LEGADO_BOOK_SOURCE_KIND) {
    try {
      const parsed = parseBookSourceDocument(content, '书源配置');
      stats.bookSources = parsed.stats.bookSources;
      stats.duplicates = parsed.stats.duplicates;
      stats.missingName = parsed.stats.missingName;
      stats.entries = parsed.stats.bookSources;
    } catch {
      stats.bookSources = 0;
      stats.entries = 0;
    }
  } else if (resource.kind === OPML_KIND) {
    const result = opmlStats(content);
    stats.feeds = result.feeds;
    stats.categories = result.categories;
    stats.entries = result.entries;
  } else {
    stats.entries = lines.filter((line) => line.trim()).length;
  }

  return stats;
}

/** 生成对外发布的内容，按 kind / format 转换。 */
export function renderPublicContent(resource) {
  if (resource.kind === 'ai_model') {
    throw new HttpError(404, 'AI 模型资源不提供公开内容');
  }

  if (resource.kind === 'rules' && isLegadoRuleType(normalizeRuleType(resource.ruleType))) {
    let body = resource.content || '';
    try {
      // 兼容升级前保存、没有唯一 ID 的规则：公开地址始终输出可导入数组。
      const parsed = parseLegadoRuleDocument(
        body,
        normalizeRuleType(resource.ruleType)
      );
      if (!parsed.errors.length) body = stringifyLegadoRules(parsed.items);
    } catch {
      /* 内容损坏时保留原文，避免公开链接直接返回 500 */
    }
    return { body, contentType: LEGADO_RULE_CONTENT_TYPE };
  }

  if (resource.kind === 'rules') {
    // 兼容升级前保存的 YAML rule-provider：发布时也做一次转换，
    // 避免旧资源在 format=yaml 时被二次包裹成非法内容。
    const yaml = normalizeRuleProviderYaml(resource.content);
    const source = yaml.converted ? yaml.content : resource.content;
    if (resource.format === 'yaml') {
      const rules = splitLines(source)
        .filter(isRuleLine)
        .map((line) => line.trim());
      const body = rules.map((line) => `  - ${JSON.stringify(line)}`).join('\n');
      return {
        body: `payload:\n${body}${rules.length ? '\n' : ''}`,
        contentType: 'text/yaml; charset=utf-8',
      };
    }
    let text = String(source).replace(/\r\n?/g, '\n');
    if (text && !text.endsWith('\n')) text += '\n';
    return { body: text, contentType: 'text/plain; charset=utf-8' };
  }

  if (resource.kind === 'tvbox_json') {
    let body = resource.content || '';
    const templates = resource.tvbox || {};
    const hasTemplates = Boolean(templates.epgTemplate || templates.logoTemplate);
    if (resource.sourceUrl || hasTemplates) {
      try {
        let strictValid = true;
        try {
          JSON.parse(body);
        } catch {
          strictValid = false;
        }
        const parsed = parseTvboxJson(body, 'TVBox 配置');
        // 兼容升级前保存、尚未经过规范化处理的旧内容。
        const resolvedCount = resource.sourceUrl
          ? resolveRelativeTvboxUrls(parsed, resource.sourceUrl)
          : 0;
        // W2-D4：模板只补 lives[] 中为空的 epg/logo，已有值不覆盖。
        const applied = applyTvboxTemplates(parsed, templates);
        if (resolvedCount || !strictValid || applied.updated > 0) {
          body = `${JSON.stringify(parsed, null, 2)}\n`;
        }
      } catch {
        /* 解析失败时保留原文，由客户端或用户处理 */
      }
    }
    return {
      body,
      contentType: 'application/json; charset=utf-8',
    };
  }

  if (resource.kind === LEGADO_BOOK_SOURCE_KIND) {
    let body = resource.content || '';
    try {
      // 兼容升级前保存的单个书源或包装对象，公开地址始终输出书源数组。
      const parsed = parseBookSourceDocument(body, '书源配置');
      body = stringifyBookSources(parsed.items);
    } catch {
      /* 内容损坏时保留原文，避免公开链接直接返回 500 */
    }
    return { body, contentType: LEGADO_BOOK_SOURCE_CONTENT_TYPE };
  }

  if (resource.kind === OPML_KIND) {
    return {
      body: renderOpmlXml(resource.content, { fallbackTitle: resource.name }),
      contentType: OPML_CONTENT_TYPE,
    };
  }

  return { body: resource.content || '', contentType: 'text/plain; charset=utf-8' };
}

export function uniqueSlug(base) {
  let slug = base || 'config';
  if (!isValidSlug(slug)) slug = 'config';
  let candidate = slug;
  let i = 2;
  while (findResourceBySlug(candidate)) {
    candidate = `${slug}-${i}`;
    i += 1;
    if (i > 999) return `config-${Date.now().toString(36)}`;
  }
  return candidate;
}

/** 提供给 AI 的当前资源上下文（超长时截断）。 */
export function buildResourceContext(resource, content, maxChars = 60000) {
  if (!resource) {
    return '当前没有打开任何资源。本次对话用于创建新配置。';
  }
  const info = KIND_INFO[resource.kind] || { label: resource.kind };
  const meta = [
    `名称：${resource.name}`,
    `类型：${resource.kind}（${info.label}）`,
  ];
  if (resource.kind === 'rules') {
    const ruleType = normalizeRuleType(resource.ruleType);
    meta.push(`规则子类型：${legadoRuleLabel(ruleType)}（${ruleType}）`);
    if (ruleType === RULE_TYPE_PROXY) {
      meta.push(`behavior：${resource.behavior}`, `输出格式：${resource.format}`);
    }
  }
  if (resource.kind === 'ai_model' && resource.ai) {
    const endpoints = Array.isArray(resource.ai.endpoints) && resource.ai.endpoints.length
      ? resource.ai.endpoints
      : defaultAiEndpoints(resource.ai.protocol);
    meta.push(
      `端点类型：${endpoints
        .map((item) => `${aiEndpointInfo(item.type)?.label || item.type}（${item.method} ${item.path}）`)
        .join('、')}`,
      `模型：${resource.ai.model || '未填写'}`,
      `接口地址：${resource.ai.baseUrl || '未填写'}`
    );
  }
  let body = content ?? resource.content ?? '';
  let truncated = false;
  if (body.length > maxChars) {
    const headLen = Math.floor(maxChars * 0.7);
    const tailLen = maxChars - headLen - 80;
    body = `${body.slice(0, headLen)}\n\n...[中间内容已截断]...\n\n${body.slice(-tailLen)}`;
    truncated = true;
  }
  return [
    '## 当前资源',
    meta.join('\n'),
    '',
    '## 当前内容',
    '```',
    body,
    '```',
    truncated ? '注意：内容过长，已截断展示。修改时请尽量只改动用户要求的部分。' : '',
  ]
    .filter(Boolean)
    .join('\n');
}
