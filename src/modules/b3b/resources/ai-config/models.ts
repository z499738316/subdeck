/*
 * 资源内多模型（AI 多模型 P1a，2026-11-26 契约）：ai.models 的保存归一化、逐行校验。
 *
 * - 每个条目 { model, mappings, enabled, type, endpoints, pricing? }：
 *   model 是上游模型名（必填）；mappings 是对外名（至少 1，资源内唯一，默认 [model]）；
 *   type 留空表示继承资源级，归一化时不得复制资源级值；
 * - 端点属于模型行且可选：空数组=未配置，网关/测试连接按有效类型+协议用默认端点；
 *   非空时逐行归一/校验（chat≤16、非对话恰好 1、name/type 行内唯一、兼容）；
 *   行缺端点字段（旧数据/旧客户端未提交）才物化资源级兼容子集/类型默认；
 * - 旧字段 upstream/capabilities/typeConfig 只在旧客户端/旧快照输入时转换，保存不保留；
 * - 原始 values 只保留模型行字段 + 可选行 pricing（只存 12 键归一值），有效值由
 *   shared/ai/models.js 在读取时派生；
 * - 错误 details 统一带 ai.models.<index>.<field>，映射带 .mappings.<j>，
 *   端点带 .endpoints.<j>.<field>。
 */
import { AI_MODEL_TYPES, normalizeAiModelType } from '../../../../shared/ai/protocol/index.js';
import {
  AI_MODEL_CONTROL_RE,
  AI_MODEL_MAX,
  AI_MODEL_NAME_MAX,
  aiModelMirror,
  aiModelMirrorEndpoints,
  aiStoredRowPricing,
  normalizeAiModelBudgetValue,
} from '../../../../shared/ai/models.js';
import { normalizeAiBudget, budgetHasConfig } from '../../../../shared/ai/budget-config.js';
import { isPlainObject } from './common.js';
import { normalizeRowEndpoints } from './model-endpoints.js';
import { normalizeAiRowPricingInput } from './pricing.js';
import type {
  AiBudgetValue,
  AiModelEndpoint,
  AiModelEntry,
  AiRowPricing,
} from '../../../../types/ai.js';
import type { AiAddError } from './endpoint-fields.js';
import type { AiEndpointFallbackShape } from './model-endpoints.js';

const MODELS_FIELD = 'ai.models';

/** 原始模型条目：字段来自用户 JSON/旧快照，校验前保留 unknown。 */
export type RawModelEntry = {
  model?: unknown;
  upstream?: unknown;
  mappings?: unknown;
  enabled: boolean;
  type?: unknown;
  endpoints?: unknown;
  pricing?: unknown;
  budget?: unknown;
};

/** 解析后的提交列表（models 已转原始条目，标志位决定校验分支）。 */
export type AiModelsInput = {
  models: RawModelEntry[];
  submitted: boolean;
  legacyInput: boolean;
  invalidFormat: boolean;
};

/** 归一后的模型行（写库值：只含 model/mappings/enabled/type/endpoints[+pricing/budget]）。 */
export type NormalizedModelRow = {
  model: string;
  mappings: string[];
  enabled: boolean;
  type: string;
  endpoints: AiModelEndpoint[];
  pricing?: AiRowPricing;
  budget?: AiBudgetValue;
};

/** 逐行归一所需的资源级上下文与开关。 */
export type AiModelShape = AiEndpointFallbackShape & {
  modelType: string;
  typeConfig: Record<string, unknown>;
  existingModels?: AiModelEntry[];
  submitted?: boolean;
  validatePricing?: boolean;
  copyLegacyPricing?: boolean;
  legacyPricing?: unknown;
};

/** existing 侧只需读取 models/model 两个回退字段。 */
type ModelsSourceExisting = {
  models?: unknown[];
  model?: unknown;
  [key: string]: unknown;
};

function trimText(value: unknown) {
  return typeof value === 'string' ? value.trim() : String(value ?? '').trim();
}

/** 保留原始字段供逐条校验；字符串/布尔归一放到 normalizeModelRow 内完成。 */
function entryFromRaw(raw: unknown): RawModelEntry {
  const source = isPlainObject(raw) ? raw : {};
  return {
    model: source.model,
    upstream: source.upstream,
    // 保留显式提交值（含非数组）：校验层需要拒绝 `mappings: 'alias'` 而不是静默忽略。
    // endpoints 显式空数组合法：表示未配置、按有效类型默认端点。
    mappings: source.mappings,
    enabled: source.enabled !== false,
    type: source.type,
    endpoints: source.endpoints,
    pricing: source.pricing,
    budget: source.budget,
  };
}

/**
 * 解析提交的模型列表（只做取值优先级，不校验）。
 * - raw.models 为数组：按提交值处理（含显式空数组，由校验层拒绝）；顶层 endpoints 忽略；
 * - raw.model 显式提交（legacy 保存/连接测试）：转单条，legacy endpoints 写入该行；
 * - 两者都未提交（toggle/旧调用）：保留既有 ai.models；再否则用 existingAi.model。
 */
export function resolveAiModelsInput(
  raw: unknown,
  existingAi: ModelsSourceExisting | null | undefined,
): AiModelsInput {
  const source = isPlainObject(raw) ? raw : {};
  if (Array.isArray(source.models)) {
    return {
      models: source.models.map(entryFromRaw),
      submitted: true,
      legacyInput: false,
      invalidFormat: false,
    };
  }
  if (source.models !== undefined && source.models !== null) {
    return { models: [], submitted: true, legacyInput: false, invalidFormat: true };
  }
  if (
    source.model === undefined &&
    source.endpoints === undefined &&
    Array.isArray(existingAi?.models) &&
    (existingAi.models.length > 0 || !trimText(existingAi?.model))
  ) {
    return {
      models: existingAi.models.map(entryFromRaw),
      submitted: false,
      legacyInput: false,
      invalidFormat: false,
    };
  }
  const legacyInput = source.model !== undefined || source.endpoints !== undefined;
  const model = source.model !== undefined ? trimText(source.model) : trimText(existingAi?.model);
  // 未提交 models 的旧客户端：顶层 endpoints 只写入这条单行；新编辑器不提交顶层端点。
  const endpoints = legacyInput ? source.endpoints : undefined;
  return {
    models: [entryFromRaw({ model, endpoints })],
    submitted: legacyInput,
    legacyInput,
    invalidFormat: false,
  };
}

/** 上游模型名：必填、trim、≤200、无控制字符。 */
function rowModelText(input: unknown, field: string, addError: AiAddError) {
  const model = trimText(input);
  if (!model) {
    addError('模型名称不能为空', field);
  } else if (model.length > AI_MODEL_NAME_MAX) {
    addError(`模型名称不能超过 ${AI_MODEL_NAME_MAX} 个字符`, field);
  } else if (AI_MODEL_CONTROL_RE.test(model)) {
    addError('模型名称不能包含换行或控制字符', field);
  }
  return model;
}

function rowType(input: unknown, field: string, addError: AiAddError) {
  const type = trimText(input).toLowerCase();
  if (!type) return '';
  if (!AI_MODEL_TYPES.includes(type)) {
    addError(`模型类型必须是 ${AI_MODEL_TYPES.join(' / ')} 之一`, field);
    return '';
  }
  return type;
}

/**
 * 对外名：必填至少 1 个；每项 trim、非空、≤200、无控制字符；数组内去重。
 * mappings 缺省/为空（旧客户端）时默认 [model]；显式提交空数组拒绝。
 */
function rowMappings(
  input: unknown,
  model: string,
  index: number,
  submitted: boolean | undefined,
  addError: AiAddError,
) {
  const field = (j: number) => `ai.models.${index}.mappings.${j}`;
  if (input === undefined || input === null) {
    return model ? [model] : [];
  }
  if (!Array.isArray(input)) {
    addError('对外名必须是数组', `ai.models.${index}.mappings`);
    return model ? [model] : [];
  }
  if (!input.length) {
    if (submitted) addError('每个模型至少保留 1 个对外名', `ai.models.${index}.mappings`);
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    const j = out.length;
    const name = trimText(item);
    if (!name) {
      addError('对外名不能为空', field(j));
      continue;
    }
    if (name.length > AI_MODEL_NAME_MAX) {
      addError(`对外名不能超过 ${AI_MODEL_NAME_MAX} 个字符`, field(j));
      continue;
    }
    if (AI_MODEL_CONTROL_RE.test(name)) {
      addError('对外名不能包含换行或控制字符', field(j));
      continue;
    }
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/*
 * 行级预算（P1a 1a）：只保存/回读/版本，不执行。
 * - undefined 保留既有行预算；null/空对象显式清空；非对象报错；
 * - 归一后无启用且无限额（预算无配置）视为未配置，不写入行。
 */
function normalizeRowBudget(
  raw: unknown,
  index: number,
  shape: AiModelShape,
  addError: AiAddError,
) {
  const field = `ai.models.${index}.budget`;
  if (raw === undefined) return normalizeAiModelBudgetValue(shape.existingModels?.[index]?.budget);
  if (raw === null || raw === '') return undefined;
  if (!isPlainObject(raw)) {
    addError('预算配置格式不正确', field);
    return undefined;
  }
  const result = normalizeAiBudget(raw);
  for (const detail of result.errorDetails || []) {
    addError(detail.message, `${field}.${detail.field.replace(/^ai\.budget\./, '')}`);
  }
  return budgetHasConfig(result.value) ? result.value : undefined;
}

function normalizeModelRow(
  raw: RawModelEntry,
  index: number,
  shape: AiModelShape,
  addError: AiAddError,
) {
  const field = (name: string) => `ai.models.${index}.${name}`;
  const model = rowModelText(raw.model, field('model'), addError);
  const type = rowType(raw.type, field('type'), addError);
  const effectiveType = type || shape.modelType;
  const mappings = rowMappings(raw.mappings, model, index, shape.submitted, addError);
  const endpoints = normalizeRowEndpoints(raw.endpoints, index, effectiveType, shape, addError);
  let pricing = normalizeRowPricing(raw, index, effectiveType, shape, addError);
  // 旧客户端单模型保存：行内没有已启用计费时复制资源级已配置价格（01 §3.4）。
  if (!pricing && shape.copyLegacyPricing && shape.legacyPricing) {
    const legacy = aiStoredRowPricing(shape.legacyPricing);
    if (legacy?.configured === true) pricing = legacy;
  }
  const row: NormalizedModelRow = {
    model,
    mappings,
    enabled: raw.enabled !== false,
    type,
    endpoints,
  };
  if (pricing) row.pricing = pricing;
  const budget = normalizeRowBudget(raw.budget, index, shape, addError);
  if (budget) row.budget = budget;
  return row;
}

/*
 * 行级 pricing（2026-11-26 契约）：
 * - undefined 保留既有行 pricing；null/{} 显式删除（未计费）；非对象报对象级错误；
 * - configured=true 时按行有效类型校验并补齐默认值；configured=false 带值原样保存不生效；
 * - 只保留 12 键；错误 field 为 ai.models.<i>.pricing.<field>。
 */
function normalizeRowPricing(
  raw: RawModelEntry,
  index: number,
  effectiveType: string,
  shape: AiModelShape,
  addError: AiAddError,
) {
  const result = normalizeAiRowPricingInput(raw.pricing, {
    existingPricing: shape.existingModels?.[index]?.pricing,
    modelType: effectiveType,
    fieldPrefix: `ai.models.${index}.pricing`,
    validate: shape.validatePricing !== false,
  });
  for (const detail of result.errorDetails) {
    addError(
      detail.message,
      detail.field,
      detail.index === undefined ? undefined : { index: detail.index, length: detail.length },
    );
  }
  return result.value;
}

/**
 * 资源内映射唯一性（跨全部模型，trim 后、区分大小写）。
 * 同一上游模型多映射、不同模型不同映射均合法；错误定位到 mappings.<j>。
 */
function addMappingDuplicateErrors(models: NormalizedModelRow[], addError: AiAddError) {
  const seen = new Map<string, { index: number; j: number }>();
  models.forEach((entry, index) => {
    entry.mappings.forEach((name, j) => {
      const previous = seen.get(name);
      if (previous === undefined) {
        seen.set(name, { index, j });
        return;
      }
      const previousLabel = `模型 ${previous.index + 1}`;
      addError(
        `与模型 ${previous.index + 1} 的对外名重复：${name}`,
        `ai.models.${index}.mappings.${j}`,
        {
          index: 0,
          length: name.length,
          duplicateOf: { index: previous.index, mapping: previous.j, label: previousLabel },
        },
      );
    });
  });
}

/**
 * 校验并归一提交的模型列表；返回 { models, model, endpoints }。
 * models 为原始条目数组（端点已归一/校验，空数组合法：新集群可先建连接、后补模型），
 * model 为兼容镜像 ai.model（首启用行首映射，空列表为 ''），endpoints 为兼容镜像 ai.endpoints（首启用行有效端点）。
 */
export function normalizeAiModels(
  source: AiModelsInput,
  shape: AiModelShape,
  addError: AiAddError,
) {
  if (source.invalidFormat) {
    addError('模型列表格式不正确', MODELS_FIELD);
    return { models: [], model: '', endpoints: [] };
  }
  const models = source.models.map((entry, index) =>
    normalizeModelRow(entry, index, { ...shape, submitted: source.submitted }, addError),
  );
  addMappingDuplicateErrors(models, addError);
  if (models.length > AI_MODEL_MAX) {
    addError(`单个资源最多 ${AI_MODEL_MAX} 个模型`, MODELS_FIELD);
  }
  const mirrorAi = {
    models,
    modelType: shape.modelType,
    protocol: shape.fallbackAi?.protocol || 'anthropic',
  };
  return {
    models,
    model: aiModelMirror(mirrorAi),
    endpoints: aiModelMirrorEndpoints(mirrorAi),
  };
}

/** 行的有效类型（供调用方复用与测试）；无效/空类型回退资源级类型。 */
export function effectiveRowType(entryType: unknown, resourceType: unknown) {
  const type = trimText(entryType).toLowerCase();
  return AI_MODEL_TYPES.includes(type) ? type : normalizeAiModelType(resourceType);
}
