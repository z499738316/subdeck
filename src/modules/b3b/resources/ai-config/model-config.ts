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
import { isPlainObject as isPlainObjectValue } from '../../../../shared/object.js';
import { AI_MAX_KEY_LENGTH, AI_PROTOCOLS, AI_THINKING_POLICIES } from './common.js';
import { normalizeAiBaseUrl } from './endpoints.js';
import { normalizeAiLimits } from './model-fields.js';
import { normalizeAiModels, resolveAiModelsInput } from './models.js';
import { normalizeAiPricing } from './pricing.js';
import { normalizeTtsTypeConfig } from './tts-config.js';
import { TTS_PROVIDER_BASE_URLS } from './type-config-specs.js';
import type {
  AiHolidayCalendar,
  AiJsonObject,
  AiModelEndpoint,
  AiModelEntry,
  AiModelResource,
} from '../../../../types/ai.js';
import type { AiAddError, AiErrorDetail } from './endpoint-fields.js';
import type { AiModelsInput, NormalizedModelRow } from './models.js';

/** 保存请求的 AI 配置输入：字段来自 HTTP body，读取前保留 unknown。 */
export type AiConfigInput = {
  modelType?: unknown;
  protocol?: unknown;
  models?: unknown;
  model?: unknown;
  endpoints?: unknown;
  baseUrl?: unknown;
  auth?: unknown;
  thinkingPolicy?: unknown;
  clearKey?: unknown;
  apiKey?: unknown;
  limits?: unknown;
  pricing?: Record<string, unknown> | null;
  capabilities?: unknown;
  typeConfig?: unknown;
  [key: string]: unknown;
};

/** existing 侧读取的 AI 配置（只读回退，不信任字段形状）。 */
export type AiConfigExisting = {
  modelType?: unknown;
  protocol?: unknown;
  models?: AiModelEntry[];
  model?: unknown;
  endpoints?: unknown;
  baseUrl?: unknown;
  auth?: string;
  thinkingPolicy?: unknown;
  hasKey?: unknown;
  limits?: unknown;
  capabilities?: unknown;
  typeConfig?: AiJsonObject;
  pricing?: Record<string, unknown> | null;
  [key: string]: unknown;
};

/** 调用开关：测试连接可跳过计费校验与密钥必填。 */
export type AiConfigOptions = {
  requireKey?: boolean;
  validatePricing?: boolean;
};

/** deps 注入：节假日日历加载器（3.0 管理端不读节假日库，缺省走内置样例）。 */
export type AiConfigDeps = {
  loadHolidayCalendar?: () => AiHolidayCalendar | undefined;
  [key: string]: unknown;
};

/** 归一化后的可写入值（写入路径负责加密本次提交的 apiKey）。 */
export type AiConfigValue = {
  protocol: string;
  endpoints: AiModelEndpoint[];
  baseUrl: string;
  model: string;
  models: NormalizedModelRow[];
  modelType: string;
  capabilities: unknown[];
  typeConfig: Record<string, unknown>;
  limits: Record<string, unknown>;
  auth: string;
  thinkingPolicy: string;
  allowPrivate: boolean;
  apiKey?: string;
  clearKey: boolean;
  pricing: Record<string, unknown>;
  [key: string]: unknown;
};

/** 归一化结果：错误/警告与可写入值。 */
export type AiConfigResult = {
  errors: string[];
  errorDetails: AiErrorDetail[];
  warnings: string[];
  value: AiConfigValue;
};

/** shape 阶段累积错误的共享目标（端点错误提前，其余延后合并）。 */
type AiShapeContext = {
  errors: string[];
  errorDetails: AiErrorDetail[];
  validatePricing: boolean;
};

/** shape 阶段产物：模型行归一结果与资源级回退。 */
type AiShapeResult = {
  modelType: string;
  modelsInput: AiModelsInput;
  modelsResult: { models: NormalizedModelRow[]; model: string; endpoints: AiModelEndpoint[] };
  modelErrors: AiErrorDetail[];
  protocolFallback: string;
  fallbackAi: AiModelResource;
  capabilities: unknown[];
  typeConfig: Record<string, unknown>;
  typeConfigProvider: string;
  pureTts: boolean;
  limits: Record<string, unknown>;
};

/** 上游连接归一结果（端点/协议/鉴权/thinking/allowPrivate）。 */
type AiConnectionResult = {
  baseResult: ReturnType<typeof normalizeAiBaseUrl>;
  models: NormalizedModelRow[];
  model: string;
  endpoints: AiModelEndpoint[];
  protocol: string;
  auth: string;
  thinkingPolicy: string;
  allowPrivate: boolean;
};

/** 密钥读取状态：本次提交/清除与既有密钥标记。 */
type AiKeyInputState = {
  auth: string;
  clearKey: boolean;
  submittedKey: string;
  existingHasKey: boolean;
  requireKey: boolean;
};

function modelRowEffectiveType(row: NormalizedModelRow, modelType: string) {
  return row.type || modelType;
}

function hasTtsModelRows(modelType: string, models: NormalizedModelRow[]) {
  return (
    modelType === 'tts' || models.some((row) => modelRowEffectiveType(row, modelType) === 'tts')
  );
}

function isPureTtsShape(modelType: string, models: NormalizedModelRow[]) {
  if (!hasTtsModelRows(modelType, models)) return false;
  if (!models.length) return true;
  return models.every((row) => modelRowEffectiveType(row, modelType) === 'tts');
}

/*
 * 模型类型先于端点归一：端点留空时的默认值、兼容矩阵与能力白名单都依赖
 * 它。未提交时保留旧类型；新建/旧客户端未提交时默认 chat，保证 1.32.2
 * 的保存行为不变。
 */
function resolveAiModelType(
  raw: AiConfigInput,
  existingAi: AiConfigExisting | null,
  addTypeError: AiAddError,
) {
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

function resolveAiProtocolFallback(
  raw: AiConfigInput,
  existingAi: AiConfigExisting | null,
  ctx: AiShapeContext,
) {
  if (raw.protocol !== undefined && raw.protocol !== null && raw.protocol !== '') {
    const protocol = String(raw.protocol).trim();
    if (!AI_PROTOCOLS.includes(protocol)) {
      ctx.errors.push('未知的上游协议');
      ctx.errorDetails.push({ field: 'ai.protocol', message: '未知的上游协议' });
    }
  }
  const fallback = String(raw.protocol ?? existingAi?.protocol ?? 'anthropic').trim();
  return fallback || 'anthropic';
}

function resolveAiTypeConfigShape(
  rawTypeConfig: unknown,
  existingTypeConfigRaw: unknown,
  fallbackTypeConfig: Record<string, unknown>,
  modelType: string,
  models: NormalizedModelRow[],
  addTypeError: AiAddError,
) {
  let typeConfig = fallbackTypeConfig;
  let typeConfigProvider = '';
  let pureTts = false;
  if (hasTtsModelRows(modelType, models)) {
    const tts = normalizeTtsTypeConfig(existingTypeConfigRaw, rawTypeConfig);
    typeConfig = tts.value;
    typeConfigProvider = tts.provider;
    pureTts = isPureTtsShape(modelType, models);
    for (const item of tts.issues) addTypeError(item.message, item.field);
  }
  return { typeConfig, typeConfigProvider, pureTts };
}

function resolveShapeModels(
  modelsInput: AiModelsInput,
  modelType: string,
  existingAi: AiConfigExisting | null,
  existingTypeConfig: Record<string, unknown>,
  fallbackAi: AiModelResource,
  shapeCtx: AiShapeContext,
) {
  const legacyPricing =
    modelsInput.legacyInput && existingAi?.pricing?.configured === true ? existingAi.pricing : null;
  const modelErrors: AiErrorDetail[] = [];
  const modelsResult = normalizeAiModels(
    modelsInput,
    {
      modelType,
      typeConfig: existingTypeConfig,
      fallbackAi,
      existingModels: existingAi?.models,
      validatePricing: shapeCtx.validatePricing,
      copyLegacyPricing: modelsInput.legacyInput,
      legacyPricing,
    },
    (message, field, extra) => {
      if (String(field).includes('.endpoints')) {
        shapeCtx.errors.push(message);
        shapeCtx.errorDetails.push({ field, message, ...(extra || {}) });
      } else {
        modelErrors.push({ field, message, ...(extra || {}) });
      }
    },
  );
  return { modelsResult, modelErrors };
}

/*
 * 错误顺序保持：端点错误先于 baseUrl，模型名/类型等错误留在原位
 * （baseUrl 之后）。因此这里一次归一，把端点类错误提前、其余延后合并。
 * 旧客户端只提交单模型时，把资源级已配置价格复制到迁移行（01 §3.4）。
 */
function resolveAiModelShape(
  raw: AiConfigInput,
  existingAi: AiConfigExisting | null,
  ctx: AiShapeContext,
  addTypeError: AiAddError,
): AiShapeResult {
  const modelType = resolveAiModelType(raw, existingAi, addTypeError);
  const modelsInput = resolveAiModelsInput(raw, existingAi);
  // 端点属于模型行：顶层 endpoints 只在旧客户端（未提交 models）时写入单行；
  // 行缺端点时的物化回退仍按资源级 protocol 选择 chat 默认协议。
  const protocolFallback = resolveAiProtocolFallback(raw, existingAi, ctx);
  const fallbackAi = { ...(existingAi || {}), protocol: protocolFallback };
  // 能力/行 typeConfig 已冻结移除：非 TTS 资源级旧 capabilities/typeConfig 只保留读取回退，
  // 新保存不写新值（由 DB 层保留旧列）；TTS 资源按白名单写入资源级 typeConfig。
  const capabilities = Array.isArray(existingAi?.capabilities) ? existingAi.capabilities : [];
  const existingTypeConfig = isPlainObjectValue(existingAi?.typeConfig)
    ? existingAi.typeConfig
    : {};
  const limits = normalizeAiLimits(raw.limits, existingAi, addTypeError);
  const { modelsResult, modelErrors } = resolveShapeModels(
    modelsInput,
    modelType,
    existingAi,
    existingTypeConfig,
    fallbackAi,
    ctx,
  );
  const ttsShape = resolveAiTypeConfigShape(
    raw.typeConfig,
    existingAi?.typeConfig,
    existingTypeConfig,
    modelType,
    modelsResult.models,
    addTypeError,
  );
  return {
    modelType,
    modelsInput,
    modelsResult,
    modelErrors,
    protocolFallback,
    fallbackAi,
    capabilities,
    typeConfig: ttsShape.typeConfig,
    typeConfigProvider: ttsShape.typeConfigProvider,
    pureTts: ttsShape.pureTts,
    limits,
  };
}

function resolveAiBaseUrl(
  raw: AiConfigInput,
  existingAi: AiConfigExisting | null,
  shape: AiShapeResult,
  errors: string[],
  errorDetails: AiErrorDetail[],
): ReturnType<typeof normalizeAiBaseUrl> {
  // 纯 TTS 资源：仅 Azure 必须填写资源域名；其他 provider 在空 baseUrl 时保存默认地址。
  let baseUrlInput = raw.baseUrl ?? existingAi?.baseUrl ?? '';
  const empty = !String(baseUrlInput ?? '').trim();
  let defaultBaseUrl = '';
  if (shape.pureTts) {
    if (!shape.typeConfigProvider) {
      // provider 缺失/非法已产生 typeConfig 字段错误，空 baseUrl 不再重复报错。
      if (empty) return { value: '' };
    } else if (
      shape.typeConfigProvider !== 'azure' &&
      Object.hasOwn(TTS_PROVIDER_BASE_URLS, shape.typeConfigProvider)
    ) {
      if (empty) {
        defaultBaseUrl = TTS_PROVIDER_BASE_URLS[shape.typeConfigProvider];
        baseUrlInput = defaultBaseUrl;
      }
    }
  }
  const baseResult = normalizeAiBaseUrl(baseUrlInput);
  if (baseResult.error) {
    errors.push(baseResult.error);
    errorDetails.push({ field: 'ai.baseUrl', message: baseResult.error });
  }
  // normalizeAiBaseUrl 会给纯域名补 '/'；默认地址按 TTS_PROVIDER_BASE_URLS 原值保存。
  if (defaultBaseUrl && baseResult.value === `${defaultBaseUrl}/`) {
    return { ...baseResult, value: defaultBaseUrl };
  }
  return baseResult;
}

function resolveAiThinkingPolicy(
  raw: AiConfigInput,
  existingAi: AiConfigExisting | null,
  errors: string[],
  errorDetails: AiErrorDetail[],
) {
  let thinkingPolicy = String(raw.thinkingPolicy ?? existingAi?.thinkingPolicy ?? 'auto').trim();
  if (!AI_THINKING_POLICIES.includes(thinkingPolicy)) {
    errors.push('未知的 thinking 策略');
    errorDetails.push({ field: 'ai.thinkingPolicy', message: '未知的 thinking 策略' });
    thinkingPolicy = 'auto';
  }
  return thinkingPolicy;
}

/*
 * 资源级预算与 key 策略自 1a 起停止配置（01 §3.7）：请求里的 `budget`/`keyStrategy`
 * 被忽略，DB 层保留旧值（旧数据/回滚读取）；模型预算随 models.<i>.budget 保存。
 */
function readAiKeyInput(
  raw: AiConfigInput,
  existingAi: AiConfigExisting | null,
  auth: string,
  requireKey: boolean,
): AiKeyInputState {
  const existingHasKey = Boolean(existingAi?.hasKey);
  const clearKey = Boolean(raw.clearKey);
  const submittedKey = String(raw.apiKey ?? '').trim();
  return { auth, clearKey, submittedKey, existingHasKey, requireKey };
}

function resolveAiApiKey(
  keyInput: AiKeyInputState,
  errors: string[],
  warnings: string[],
  errorDetails: AiErrorDetail[],
) {
  const { auth, clearKey, submittedKey, existingHasKey, requireKey } = keyInput;
  const fail = (message: string, field: string) => {
    errors.push(message);
    errorDetails.push({ field, message });
  };
  if (clearKey && submittedKey) {
    fail('不能同时保存并清除 API Key', 'ai.clearKey');
  }
  if (submittedKey.length > AI_MAX_KEY_LENGTH) {
    fail(`API Key 不能超过 ${AI_MAX_KEY_LENGTH} 个字符`, 'ai.apiKey');
  } else if (/\s/.test(submittedKey)) {
    fail('API Key 不能包含空白字符', 'ai.apiKey');
  }

  let apiKey: string | undefined;
  if (auth === 'none') {
    if (submittedKey && !clearKey) {
      warnings.push('当前选择「上游不需要鉴权」，填写的 API Key 不会被使用');
    }
  } else if (clearKey) {
    fail('清除 API Key 前请先勾选「上游不需要鉴权」', 'ai.clearKey');
  } else if (submittedKey) {
    apiKey = submittedKey;
  } else if (!existingHasKey && requireKey) {
    fail('请填写 API Key，或勾选「上游不需要鉴权」', 'ai.apiKey');
  }
  return apiKey;
}

function resolveAiConnection(
  raw: AiConfigInput,
  existingAi: AiConfigExisting | null,
  shape: AiShapeResult,
  errors: string[],
  errorDetails: AiErrorDetail[],
): AiConnectionResult {
  const baseResult = resolveAiBaseUrl(raw, existingAi, shape, errors, errorDetails);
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
  const thinkingPolicy = resolveAiThinkingPolicy(raw, existingAi, errors, errorDetails);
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

function appendTypeErrors(
  typeErrors: AiErrorDetail[],
  errors: string[],
  errorDetails: AiErrorDetail[],
) {
  for (const item of typeErrors) {
    errors.push(item.message);
    errorDetails.push(item);
  }
}

/**
 * 校验单个 AI 模型上游的配置。
 * apiKey 为 undefined 表示“保留已保存的密钥”；clearKey 为 true 表示显式清除。
 */
export function normalizeAiModelConfig(
  input: AiConfigInput = {},
  existingAi: AiConfigExisting | null = null,
  { requireKey = true, validatePricing = true }: AiConfigOptions = {},
  deps: AiConfigDeps = {},
): AiConfigResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  // 与 base 一致：null/非对象输入归一为 {}（HTTP schema 已拒绝非对象，此守卫仅内部调用路径）。
  const raw: AiConfigInput = input && typeof input === 'object' ? input : {};
  const errorDetails: AiErrorDetail[] = [];
  const typeErrors: AiErrorDetail[] = [];
  const addTypeError: AiAddError = (message, field) => {
    typeErrors.push({ field, message });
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
  appendTypeErrors(typeErrors, errors, errorDetails);
  const keyInput = readAiKeyInput(raw, existingAi, conn.auth, requireKey);
  const apiKey = resolveAiApiKey(keyInput, errors, warnings, errorDetails);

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
