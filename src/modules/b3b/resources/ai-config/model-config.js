/*
 * AI 模型上游配置归一化入口（S4-4 从 src/resources.js 的 normalizeAiModelConfig 搬移）。
 * src/resources.js 以同名再导出 normalizeAiModelConfig；本目录只供 src/resources.js 引用。
 *
 * 顺序约定（errors[0] 决定 400 的 message，必须保持）：端点 → baseUrl → 模型名称 →
 * thinking 策略 → 计费 → 类型类错误（延后合并）→ API Key。
 * 上游密钥：existing 只读 hasKey（启用密钥列表）；value.apiKey 只在本次提交时保留。
 * 资源级预算/key 策略不再由保存请求配置（模型预算随 models.<i>.budget）。
 */
import {
  AI_MODEL_TYPES,
  aiEndpointProtocol,
  normalizeAiAuthMode,
} from '../../../../shared/ai/protocol/index.js';
import { AI_MAX_KEY_LENGTH, AI_PROTOCOLS, AI_THINKING_POLICIES } from './common.js';
import { normalizeAiBaseUrl } from './endpoints.js';
import { normalizeAiLimits } from './model-fields.js';
import { normalizeAiModels, resolveAiModelsInput } from './models.js';
import { normalizeAiPricing } from './pricing.js';
import { TTS_PROVIDER_BASE_URLS } from './type-config-specs.js';

/*
 * 模型类型先于端点归一：端点留空时的默认值、兼容矩阵与能力白名单都依赖
 * 它。未提交时保留旧类型；新建/旧客户端未提交时默认 chat，保证 1.32.2
 * 的保存行为不变。
 */
function resolveAiModelType(raw, existingAi, addTypeError) {
  const rawModelType = raw.modelType ?? existingAi?.modelType;
  let modelType = 'chat';
  if (rawModelType !== undefined && rawModelType !== null && rawModelType !== '') {
    const candidate = String(rawModelType).trim().toLowerCase();
    if (!AI_MODEL_TYPES.includes(candidate)) {
      addTypeError(`模型类型必须是 ${AI_MODEL_TYPES.join(' / ')} 之一`, 'ai.modelType');
    } else {
      modelType = candidate;
    }
  }
  return modelType;
}

function resolveAiModelShape(raw, existingAi, ctx, addTypeError) {
  const { validatePricing } = ctx;
  const modelType = resolveAiModelType(raw, existingAi, addTypeError);
  const modelsInput = resolveAiModelsInput(raw, existingAi);
  // 端点属于模型行：顶层 endpoints 只在旧客户端（未提交 models）时写入单行；
  // 行缺端点时的物化回退仍按资源级 protocol 选择 chat 默认协议。
  if (raw.protocol !== undefined && raw.protocol !== null && raw.protocol !== '') {
    const protocol = String(raw.protocol).trim();
    if (!AI_PROTOCOLS.includes(protocol)) ctx.errors.push('未知的上游协议');
  }
  const protocolFallback = String(raw.protocol ?? existingAi?.protocol ?? 'anthropic').trim();
  const fallbackAi = { ...(existingAi || {}), protocol: protocolFallback || 'anthropic' };
  // 能力/行 typeConfig 已冻结移除：资源级旧 capabilities/typeConfig 只保留读取回退，
  // 新保存不写新值（由 DB 层保留旧列）；limits 仍按旧字段透传。
  const capabilities = Array.isArray(existingAi?.capabilities) ? existingAi.capabilities : [];
  const typeConfig = isPlainObjectValue(existingAi?.typeConfig) ? existingAi.typeConfig : {};
  const limits = normalizeAiLimits(raw.limits, existingAi, addTypeError);
  /*
   * 错误顺序保持：端点错误先于 baseUrl，模型名/类型等错误留在原位
   * （baseUrl 之后）。因此这里一次归一，把端点类错误提前、其余延后合并。
   * 旧客户端只提交单模型时，把资源级已配置价格复制到迁移行（01 §3.4）。
   */
  const legacyPricing =
    modelsInput.legacyInput && existingAi?.pricing?.configured === true ? existingAi.pricing : null;
  const modelErrors = [];
  const modelsResult = normalizeAiModels(
    modelsInput,
    {
      modelType,
      typeConfig,
      fallbackAi,
      existingModels: existingAi?.models,
      validatePricing,
      copyLegacyPricing: modelsInput.legacyInput,
      legacyPricing,
    },
    (message, field, extra) => {
      if (String(field).includes('.endpoints')) {
        ctx.errors.push(message);
        ctx.errorDetails.push({ field, message, ...(extra || {}) });
      } else {
        modelErrors.push({ field, message, ...(extra || {}) });
      }
    },
  );
  return {
    modelType,
    modelsInput,
    modelsResult,
    modelErrors,
    protocolFallback: fallbackAi.protocol,
    fallbackAi,
    capabilities,
    typeConfig,
    limits,
  };
}

function isPlainObjectValue(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function resolveAiBaseUrl(raw, existingAi, modelType, typeConfig, errors) {
  // TTS 的 baseUrl 可按 provider 取默认值；azure 没有默认，必须填写资源域名。
  let baseUrlInput = raw.baseUrl ?? existingAi?.baseUrl ?? '';
  if (modelType === 'tts') {
    const provider = typeof typeConfig.provider === 'string' ? typeConfig.provider : '';
    if (!String(baseUrlInput ?? '').trim() && TTS_PROVIDER_BASE_URLS[provider]) {
      baseUrlInput = TTS_PROVIDER_BASE_URLS[provider];
    }
  }
  const baseResult = normalizeAiBaseUrl(baseUrlInput);
  if (baseResult.error) {
    errors.push(baseResult.error);
  }
  return baseResult;
}

function resolveAiThinkingPolicy(raw, existingAi, errors) {
  let thinkingPolicy = String(raw.thinkingPolicy ?? existingAi?.thinkingPolicy ?? 'auto').trim();
  if (!AI_THINKING_POLICIES.includes(thinkingPolicy)) {
    errors.push('未知的 thinking 策略');
    thinkingPolicy = 'auto';
  }
  return thinkingPolicy;
}

/*
 * 资源级预算与 key 策略自 1a 起停止配置（01 §3.7）：请求里的 `budget`/`keyStrategy`
 * 被忽略，DB 层保留旧值（旧数据/回滚读取）；模型预算随 models.<i>.budget 保存。
 */
function readAiKeyInput(raw, existingAi, auth, requireKey) {
  const existingHasKey = Boolean(existingAi?.hasKey);
  const clearKey = Boolean(raw.clearKey);
  const submittedKey = String(raw.apiKey ?? '').trim();
  return { auth, clearKey, submittedKey, existingHasKey, requireKey };
}

function resolveAiApiKey(keyInput, errors, warnings) {
  const { auth, clearKey, submittedKey, existingHasKey, requireKey } = keyInput;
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
  return apiKey;
}

function resolveAiConnection(raw, existingAi, shape, errors, errorDetails) {
  const baseResult = resolveAiBaseUrl(raw, existingAi, shape.modelType, shape.typeConfig, errors);
  // 模型名/上游/类型等错误保持在 baseUrl 之后；端点类错误已在 shape 阶段提前。
  for (const item of shape.modelErrors) {
    errors.push(item.message);
    errorDetails.push(item);
  }
  const modelsResult = shape.modelsResult;
  // ai_endpoints / ai_protocol 兼容镜像：首个启用行的端点，旧代码/回滚可读。
  const endpoints = modelsResult.endpoints;
  const protocol = aiEndpointProtocol(endpoints, shape.protocolFallback);
  /*
   * 可写入的鉴权方式收敛为 auto / none：旧值（x-api-key / bearer）、空值与
   * 未知值静默归一为 auto，不再报错；编辑未携带 auth 时继承当前生效值
   * （当前为 none 则保持 none）。
   */
  const auth = normalizeAiAuthMode(raw.auth, existingAi?.auth);
  const thinkingPolicy = resolveAiThinkingPolicy(raw, existingAi, errors);
  // 2026-11-26 用户口径：AI 上游恒允许本机/局域网，不再因缺省/历史/显式值回落为 false。
  const allowPrivate = true;
  return {
    baseResult,
    models: modelsResult.models,
    model: modelsResult.model,
    endpoints,
    protocol,
    auth,
    thinkingPolicy,
    allowPrivate,
  };
}

/**
 * 校验单个 AI 模型上游的配置。
 * apiKey 为 undefined 表示“保留已保存的密钥”；clearKey 为 true 表示显式清除。
 */
export function normalizeAiModelConfig(
  input = {},
  existingAi = null,
  { requireKey = true, validatePricing = true } = {},
  deps = {},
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
  const errorTarget = { errors, errorDetails, validatePricing };
  const shape = resolveAiModelShape(raw, existingAi, errorTarget, addTypeError);
  const conn = resolveAiConnection(raw, existingAi, shape, errors, errorDetails);
  // 测试连接只关心上游连接，计费输错不阻止测试；保存时才执行同样校验。
  const pricingResult = normalizeAiPricing(
    raw,
    existingAi,
    {
      validate: validatePricing,
      modelType: shape.modelType,
    },
    deps,
  );
  errors.push(...pricingResult.errors);
  warnings.push(...pricingResult.warnings);
  errorDetails.push(...(pricingResult.errorDetails || []));
  // 类型/能力/端点/typeConfig/limits 的错误统一并回 errors，保持原有顺序。
  errors.push(...typeErrors);
  const keyInput = readAiKeyInput(raw, existingAi, conn.auth, requireKey);
  const apiKey = resolveAiApiKey(keyInput, errors, warnings);

  return {
    errors,
    errorDetails,
    warnings,
    value: {
      protocol: conn.protocol,
      endpoints: conn.endpoints,
      baseUrl: conn.baseResult.value || '',
      model: conn.model,
      models: conn.models,
      modelType: shape.modelType,
      capabilities: shape.capabilities,
      typeConfig: shape.typeConfig,
      limits: shape.limits,
      auth: conn.auth,
      thinkingPolicy: conn.thinkingPolicy,
      allowPrivate: conn.allowPrivate,
      apiKey,
      clearKey: keyInput.clearKey,
      pricing: pricingResult.value,
    },
  };
}
