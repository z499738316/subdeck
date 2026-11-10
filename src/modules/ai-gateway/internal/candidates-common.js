import {
  aiEndpointSemantic,
  defaultAiEndpoints,
  findAiEndpoint,
  inferAiModelType,
  normalizeAiAuthMode,
  normalizeAiModelType,
} from '../../../shared/ai/protocol/index.js';
import { findResourceById } from '../../../db.js';
import { hasEnabledExtraKeys } from '../upstream-keys.js';
import { nextRandom } from '../state.js';

export const DEFAULT_MODEL_WEIGHT = 10;
export const MIN_MODEL_WEIGHT = 1;
export const MAX_MODEL_WEIGHT = 100;

/** 权重有效性：1–100 整数（API 写入允许数字字符串）才生效，否则按默认 10。 */
export function normalizeModelWeight(value) {
  let weight = value;
  if (typeof value === 'string' && value.trim() !== '') weight = Number(value);
  if (
    typeof weight === 'number' &&
    Number.isInteger(weight) &&
    weight >= MIN_MODEL_WEIGHT &&
    weight <= MAX_MODEL_WEIGHT
  ) {
    return weight;
  }
  return DEFAULT_MODEL_WEIGHT;
}

export function modelWeightOf(aggregate, resourceId) {
  const weights = aggregate?.config?.modelWeights;
  if (!weights || typeof weights !== 'object' || Array.isArray(weights)) {
    return DEFAULT_MODEL_WEIGHT;
  }
  const key = String(resourceId);
  if (!Object.hasOwn(weights, key)) return DEFAULT_MODEL_WEIGHT;
  return normalizeModelWeight(weights[key]);
}

const CLIENT_MODEL_MAX_LENGTH = 120;

/** 客户端请求模型名：只接受字符串并去掉首尾空白；常规策略按它精确匹配。 */
export function normalizeClientModel(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function isNormalStrategy(aggregate) {
  return aggregate?.config?.strategy === 'normal';
}

export function clientModelLabel(model) {
  return model.length > CLIENT_MODEL_MAX_LENGTH ? model.slice(0, CLIENT_MODEL_MAX_LENGTH) : model;
}

/** 端点对应的上游协议：语义为 Anthropic Messages 的端点才走 Anthropic。 */
export function endpointWire(endpoint) {
  return aiEndpointSemantic(endpoint) === 'anthropic' ? 'anthropic' : 'openai';
}

export function missingEndpointMessage(inbound) {
  switch (inbound) {
    case 'openai':
      return '所选 AI 模型未配置 OpenAI Chat Completions 端点，请先在模型设置中添加';
    case 'responses':
      return '所选 AI 模型未配置 OpenAI Responses 端点（/v1/responses），请先在模型设置中添加';
    case 'responses-compact':
      return '所选 AI 模型未配置 OpenAI Responses Compact 端点（/v1/responses/compact），请先在模型设置中添加';
    default:
      return '所选 AI 模型未配置 Anthropic Messages 端点，请先在模型设置中添加';
  }
}

/** 资源的端点类型列表，供 /v1/models 的 supported_endpoint_types 使用。 */
export function resourceEndpointTypes(ai) {
  return [
    ...new Set(
      (Array.isArray(ai?.endpoints) && ai.endpoints.length
        ? ai.endpoints
        : defaultAiEndpoints(ai?.protocol)
      ).map((item) => item.type),
    ),
  ];
}

export function enabledAiResources(aggregate) {
  const ids = Array.isArray(aggregate?.config?.modelIds) ? aggregate.config.modelIds : [];
  const resources = [];
  const seen = new Set();
  for (const rawId of ids) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    const resource = findResourceById(id);
    if (resource && resource.kind === 'ai_model') resources.push(resource);
  }
  return resources;
}

export function isAiResourceReady(resource) {
  if (normalizeAiAuthMode(resource?.ai?.auth) === 'none') return true;
  if (resource?.ai?.hasKey) return true;
  // D8：没有默认 ai_key 但配置了启用的上游额外 key，也算可用；
  // 未配置额外 key 时结果与 1.29.1 完全一致。
  return resource?.kind === 'ai_model' && hasEnabledExtraKeys(resource.id);
}

/** 按聚合 config.modelIds 顺序排列候选；不在列表中的资源保持原有相对顺序排在最后。 */
export function orderByModelIds(aggregate, resources) {
  const ids = Array.isArray(aggregate?.config?.modelIds) ? aggregate.config.modelIds : [];
  if (!ids.length) return resources;
  const positions = new Map();
  for (const rawId of ids) {
    const id = Number(rawId);
    if (Number.isInteger(id) && id > 0 && !positions.has(id)) {
      positions.set(id, positions.size);
    }
  }
  if (!positions.size) return resources;
  const tail = Number.MAX_SAFE_INTEGER;
  return resources
    .map((resource, index) => ({ resource, index }))
    .sort((a, b) => {
      const aPos = positions.has(a.resource.id) ? positions.get(a.resource.id) : tail;
      const bPos = positions.has(b.resource.id) ? positions.get(b.resource.id) : tail;
      return aPos - bPos || a.index - b.index;
    })
    .map((entry) => entry.resource);
}

/**
 * 在给定候选池内按权重做不放回抽样，返回完整尝试顺序。
 * 权重在池内重新归一化（总和不必为 100）；同一池内绝不重复。
 */
export function weightedOrder(pool, aggregate) {
  const remaining = pool.map((resource) => ({
    resource,
    weight: modelWeightOf(aggregate, resource.id),
  }));
  const ordered = [];
  while (remaining.length) {
    const total = remaining.reduce((sum, item) => sum + item.weight, 0);
    // nextRandom() 严格小于 1，target 一定落在 [0, total) 内。
    let target = nextRandom() * total;
    let picked = remaining.length - 1;
    for (let index = 0; index < remaining.length; index += 1) {
      target -= remaining[index].weight;
      if (target < 0) {
        picked = index;
        break;
      }
    }
    ordered.push(remaining[picked].resource);
    remaining.splice(picked, 1);
  }
  return ordered;
}

export { inferAiModelType, normalizeAiModelType, findAiEndpoint };
