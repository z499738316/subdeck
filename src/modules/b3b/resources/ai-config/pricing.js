/*
 * AI 模型计费配置归一化（S4-4 从 src/resources.js 的 normalizeAiPricing 搬移）。
 *
 * 状态传递：createPricingContext 产出 ctx（errors / errorDetails / warnings / pick /
 * addError），各段按原顺序依次读取同一份 source 并向同一组数组追加错误与警告；
 * finishPricing 是返回值的唯一出口。
 */
import {
  aiBillingUnitCompatible,
  aiDefaultBillingUnit,
  aiDefaultBillingUnitSize,
  normalizeAiBillingUnit,
} from '../../../../shared/ai/protocol/index.js';
import {
  ExpressionError,
  isValidBillingMode,
  validateExpression,
} from '../../../../shared/ai/pricing/index.js';
import { AI_ROW_PRICING_KEYS, aiStoredRowPricing } from '../../../../shared/ai/models.js';
import {
  AI_MULTIPLIER_MAX,
  AI_MULTIPLIER_MAX_DECIMALS,
  AI_PRICE_MAX,
  AI_PRICE_MAX_DECIMALS,
  AI_UNIT_SIZE_MAX,
  AI_UNIT_SIZE_MAX_DECIMALS,
} from './common.js';
import { aiBillingFlag, normalizeAiBillingNumber } from './pricing-number.js';

function resolvePricingSource(rawAi) {
  const raw = rawAi && typeof rawAi === 'object' ? rawAi : {};
  const nested = raw.pricing && typeof raw.pricing === 'object' ? raw.pricing : null;
  const flatKeys = [
    'inputPrice',
    'outputPrice',
    'cacheWritePrice',
    'cacheReadPrice',
    'requestPrice',
    'request',
    'multiplier',
    'unit',
    'billingUnit',
    'unitSize',
    'billingUnitSize',
    'unitPrice',
    'billingUnitPrice',
    'input',
    'output',
    'cacheWrite',
    'cacheRead',
    'enabled',
    'configured',
    'mode',
    'billingMode',
    'expression',
    'billingExpression',
  ];
  const hasFlat = flatKeys.some((key) => raw[key] !== undefined);
  return nested || (hasFlat ? raw : null);
}

function buildPricingFallback(existingAi, modelType) {
  const existing = existingAi?.pricing || {};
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
  return { fallback, defaultUnit };
}

function mapPricingField(field, fieldPrefix) {
  if (!fieldPrefix) return field;
  if (typeof field !== 'string' || !field) return fieldPrefix;
  if (field === 'ai.pricing') return fieldPrefix;
  if (field.startsWith('ai.pricing.')) return `${fieldPrefix}${field.slice('ai.pricing'.length)}`;
  return field;
}

function createPricingContext(source, fieldPrefix = '', deps = {}) {
  const errors = [];
  const errorDetails = [];
  const warnings = [];
  const loadHolidayCalendar =
    typeof deps.loadHolidayCalendar === 'function' ? deps.loadHolidayCalendar : () => undefined;
  const pick = (keys, defaultValue) => {
    for (const key of keys) {
      if (source[key] !== undefined) return source[key];
    }
    return defaultValue;
  };
  const addError = (message, field, extra = {}) => {
    errors.push(message);
    errorDetails.push({ field: mapPricingField(field, fieldPrefix), message, ...extra });
  };
  return { errors, errorDetails, warnings, pick, addError, fieldPrefix, loadHolidayCalendar };
}

function resolvePricingMode({ pick, addError }, fallback, modelType) {
  const rawMode = pick(['mode', 'billingMode'], undefined);
  let mode = fallback.mode;
  if (rawMode !== undefined) {
    const text = typeof rawMode === 'string' ? rawMode.trim() : '';
    if (!isValidBillingMode(text)) {
      addError(
        '计费方式必须是 usage / per_request / per_unit / expression 之一',
        'ai.pricing.mode',
      );
    } else if (modelType === 'chat' && text === 'per_unit') {
      addError('对话模型不支持按单位计费，请使用按量、按次或表达式', 'ai.pricing.mode');
    } else {
      mode = text;
    }
  }
  return mode;
}

function validatePricingExpression(addError, expression, loadHolidayCalendar) {
  try {
    // 保存校验会跑 2026–2028 固定样例向量；这些样例只用于确认表达式可求值，
    // 不是本次配置实际使用的年份，样例产生的节假日缺失提示不能进入保存响应。
    validateExpression(expression, loadHolidayCalendar());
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
        { index: 0, length: 1 },
      );
    }
  }
}

function resolvePricingExpression({ pick, addError, loadHolidayCalendar }, fallback) {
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
    validatePricingExpression(addError, expression, loadHolidayCalendar);
  }
  return expression;
}

function resolvePricingUnit({ pick, addError }, { fallback, defaultUnit, modelType, mode }) {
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
  return { unit, rawUnit };
}

function resolvePricingUnitSize({ pick, addError }, { fallback, modelType, unit, rawUnit }) {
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
  return unitSize;
}

function applyPricingNumbers({ errors, pick, addError, fieldPrefix }, fallback, pricing) {
  const fields = [
    ['input', ['inputPrice', 'input'], '输入价格', AI_PRICE_MAX, AI_PRICE_MAX_DECIMALS],
    ['output', ['outputPrice', 'output'], '输出价格', AI_PRICE_MAX, AI_PRICE_MAX_DECIMALS],
    [
      'cacheWrite',
      ['cacheWritePrice', 'cacheWrite'],
      '缓存写入价格',
      AI_PRICE_MAX,
      AI_PRICE_MAX_DECIMALS,
    ],
    [
      'cacheRead',
      ['cacheReadPrice', 'cacheRead'],
      '缓存读取价格',
      AI_PRICE_MAX,
      AI_PRICE_MAX_DECIMALS,
    ],
    ['request', ['requestPrice', 'request'], '每次请求价格', AI_PRICE_MAX, AI_PRICE_MAX_DECIMALS],
    [
      'unitPrice',
      ['unitPrice', 'billingUnitPrice'],
      '单位价格',
      AI_PRICE_MAX,
      AI_PRICE_MAX_DECIMALS,
    ],
    ['multiplier', ['multiplier'], '倍率', AI_MULTIPLIER_MAX, AI_MULTIPLIER_MAX_DECIMALS],
  ];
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
      // 行级计费（fieldPrefix）需要字段级定位；资源级保持既有「只进 errors」。
      if (key === 'unitPrice' || fieldPrefix) addError(result.error, `ai.pricing.${key}`);
      else errors.push(result.error);
    } else {
      pricing[key] = result.value;
    }
  }
}

function finishPricing({ errors, errorDetails, warnings, pick, addError }, fallback, pricing) {
  pricing.configured = aiBillingFlag(
    pick(['enabled', 'configured'], undefined),
    fallback.configured,
  );
  if (pricing.mode === 'expression' && pricing.configured && !pricing.expression) {
    addError('表达式计费模式启用后必须填写表达式', 'ai.pricing.expression');
  }
  if (pricing.mode === 'per_unit' && pricing.configured && pricing.unitPrice === 0) {
    warnings.push('启用按单位计费后，单位价格为 0，费用将始终为 0');
  }
  return { errors, errorDetails, warnings, value: pricing };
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
export function normalizeAiPricing(
  rawAi,
  existingAi,
  { validate = true, modelType = 'chat', fieldPrefix = '' } = {},
  deps = {},
) {
  const source = resolvePricingSource(rawAi);
  const { fallback, defaultUnit } = buildPricingFallback(existingAi, modelType);

  if (!source) return { errors: [], errorDetails: [], warnings: [], value: fallback };
  if (!validate) return { errors: [], errorDetails: [], warnings: [], value: fallback };

  const ctx = createPricingContext(source, fieldPrefix, deps);
  const mode = resolvePricingMode(ctx, fallback, modelType);
  const expression = resolvePricingExpression(ctx, fallback);
  const { unit, rawUnit } = resolvePricingUnit(ctx, { fallback, defaultUnit, modelType, mode });
  const unitSize = resolvePricingUnitSize(ctx, { fallback, modelType, unit, rawUnit });
  const pricing = { ...fallback, mode, expression, unit, unitSize };
  applyPricingNumbers(ctx, fallback, pricing);
  return finishPricing(ctx, fallback, pricing);
}

/**
 * 行级 pricing 保存归一（01 §3.3.1 冻结）：
 * - undefined：保留既有行 pricing（旧客户端/旧编辑器不丢行价格）；
 * - null / {}：显式继承（删除行 pricing）；
 * - 非对象：对象级错误；
 * - 其他对象：按行有效类型归一为 12 键（未知键丢弃），configured=false 带值也原样保留。
 * 错误 field 为 `${fieldPrefix}.<field>`；validate=false（测试连接）不校验、不报错。
 */
export function normalizeAiRowPricingInput(
  rawPricing,
  {
    existingPricing = undefined,
    modelType = 'chat',
    fieldPrefix = 'ai.pricing',
    validate = true,
  } = {},
) {
  if (!validate) {
    const kept = aiStoredRowPricing(rawPricing) || aiStoredRowPricing(existingPricing);
    return { value: kept || undefined, errors: [], errorDetails: [], warnings: [] };
  }
  if (rawPricing === undefined) {
    return {
      value: aiStoredRowPricing(existingPricing) || undefined,
      errors: [],
      errorDetails: [],
      warnings: [],
    };
  }
  if (rawPricing === null) return { value: undefined, errors: [], errorDetails: [], warnings: [] };
  if (typeof rawPricing !== 'object' || Array.isArray(rawPricing)) {
    const message = '价格配置必须是对象';
    return { value: undefined, errors: [message], errorDetails: [{ field: fieldPrefix, message }] };
  }
  if (!Object.keys(rawPricing).length) {
    return { value: undefined, errors: [], errorDetails: [], warnings: [] };
  }
  const result = normalizeAiPricing({ pricing: rawPricing }, null, {
    validate: true,
    modelType,
    fieldPrefix,
  });
  const value = {};
  for (const key of AI_ROW_PRICING_KEYS) {
    if (result.value[key] !== undefined) value[key] = result.value[key];
  }
  return { ...result, value };
}
