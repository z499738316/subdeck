/*
 * AI 模型上游配置归一化入口（S4-4 从 src/resources.js 的 normalizeAiModelConfig 搬移）。
 * src/resources.js 以同名再导出 normalizeAiModelConfig；本目录只供 src/resources.js 引用。
 *
 * 顺序约定（errors[0] 决定 400 的 message，必须保持）：端点 → baseUrl → 模型名称 →
 * thinking 策略 → 计费 → 类型类错误（延后合并）→ 预算 → keyStrategy → API Key。
 * 上游密钥：existing 只读 hasKey；value.apiKey 只在本次提交时等于提交值，否则为 undefined。
 */
import net from 'node:net';
import {
  AI_MODEL_TYPES,
  aiEndpointProtocol,
  defaultAiEndpointsForModelType,
  normalizeAiAuthMode,
} from '../../../shared/ai/protocol/index.js';
import { normalizeAiBudget } from '../../../shared/ai/budget-config.js';
import { isBlockedHostname, isPrivateIp } from '../../../tvbox.js';
import { AI_MAX_KEY_LENGTH, AI_THINKING_POLICIES } from './common.js';
import {
  normalizeAiBaseUrl,
  normalizeAiEndpoints,
  validateAiModelTypeEndpoints,
} from './endpoints.js';
import { normalizeAiCapabilities, normalizeAiLimits } from './model-fields.js';
import { normalizeAiPricing } from './pricing.js';
import { normalizeAiTypeConfig } from './type-config.js';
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

function resolveAiModelShape(raw, existingAi, errors, addTypeError) {
  const modelType = resolveAiModelType(raw, existingAi, addTypeError);
  const endpointResult = normalizeAiEndpoints(
    raw.endpoints,
    existingAi,
    raw.protocol ?? existingAi?.protocol,
    modelType,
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
    addTypeError,
  );
  const typeConfig = normalizeAiTypeConfig(raw.typeConfig, existingAi, modelType, addTypeError);
  const limits = normalizeAiLimits(raw.limits, existingAi, addTypeError);
  return { modelType, endpoints, protocol, capabilities, typeConfig, limits };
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

function resolveAiModelName(raw, existingAi, errors) {
  const model = String(raw.model ?? existingAi?.model ?? '').trim();
  if (!model) {
    errors.push('模型名称不能为空');
  } else if (model.length > 200) {
    errors.push('模型名称不能超过 200 个字符');
  } else if (
    // eslint-disable-next-line no-control-regex -- 有意拒绝模型名中的 C0 控制字符和 DEL
    /[\u0000-\u001f\u007f]/.test(model)
  ) {
    errors.push('模型名称不能包含换行或控制字符');
  }
  return model;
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
 * D8 预算与上游 key 策略：budget 未提交时保留旧值（普通保存不清空预算）；
 * 显式提交空对象/空值视为清空。只做字段级校验，不读取数据库。
 */
function resolveAiBudget(raw, existingAi, errors, errorDetails) {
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
  return budget;
}

function resolveAiKeyStrategy(raw, existingAi, errors) {
  let keyStrategy = existingAi?.keyStrategy === 'first' ? 'first' : 'rotate';
  if (raw.keyStrategy !== undefined && raw.keyStrategy !== null && raw.keyStrategy !== '') {
    const value = String(raw.keyStrategy).trim();
    if (value !== 'rotate' && value !== 'first') {
      errors.push('上游密钥策略必须是 rotate 或 first');
    } else {
      keyStrategy = value;
    }
  }
  return keyStrategy;
}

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

function warnPrivateBaseUrl(baseResult, allowPrivate, warnings) {
  if (baseResult.parsed && !allowPrivate) {
    const host = baseResult.parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (isBlockedHostname(host) || (net.isIP(host) > 0 && isPrivateIp(host))) {
      warnings.push(
        '接口地址指向本机或局域网；如需连接 Ollama、LM Studio 等服务，请开启「允许访问本机与局域网」',
      );
    }
  }
}

function resolveAiConnection(raw, existingAi, shape, errors) {
  const baseResult = resolveAiBaseUrl(raw, existingAi, shape.modelType, shape.typeConfig, errors);
  const model = resolveAiModelName(raw, existingAi, errors);
  /*
   * 可写入的鉴权方式收敛为 auto / none：旧值（x-api-key / bearer）、空值与
   * 未知值静默归一为 auto，不再报错；编辑未携带 auth 时继承当前生效值
   * （当前为 none 则保持 none）。
   */
  const auth = normalizeAiAuthMode(raw.auth, existingAi?.auth);
  const thinkingPolicy = resolveAiThinkingPolicy(raw, existingAi, errors);
  const allowPrivate =
    raw.allowPrivate === undefined ? Boolean(existingAi?.allowPrivate) : Boolean(raw.allowPrivate);
  return { baseResult, model, auth, thinkingPolicy, allowPrivate };
}

/**
 * 校验单个 AI 模型上游的配置。
 * apiKey 为 undefined 表示“保留已保存的密钥”；clearKey 为 true 表示显式清除。
 */
export function normalizeAiModelConfig(
  input = {},
  existingAi = null,
  { requireKey = true, validatePricing = true } = {},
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

  const shape = resolveAiModelShape(raw, existingAi, errors, addTypeError);
  const conn = resolveAiConnection(raw, existingAi, shape, errors);
  // 测试连接只关心上游连接，计费输错不阻止测试；保存时才执行同样校验。
  const pricingResult = normalizeAiPricing(raw, existingAi, {
    validate: validatePricing,
    modelType: shape.modelType,
  });
  errors.push(...pricingResult.errors);
  warnings.push(...pricingResult.warnings);
  errorDetails.push(...(pricingResult.errorDetails || []));
  // 类型/能力/端点/typeConfig/limits 的错误统一并回 errors，保持原有顺序。
  errors.push(...typeErrors);
  const keyInput = readAiKeyInput(raw, existingAi, conn.auth, requireKey);

  const budget = resolveAiBudget(raw, existingAi, errors, errorDetails);
  const keyStrategy = resolveAiKeyStrategy(raw, existingAi, errors);
  const apiKey = resolveAiApiKey(keyInput, errors, warnings);
  warnPrivateBaseUrl(conn.baseResult, conn.allowPrivate, warnings);

  return {
    errors,
    errorDetails,
    warnings,
    value: {
      protocol: shape.protocol,
      endpoints: shape.endpoints,
      baseUrl: conn.baseResult.value || '',
      model: conn.model,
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
      budget,
      keyStrategy,
    },
  };
}
