import {
  aiEndpointSemantic,
  aiEndpointsOf,
  normalizeAiAuthMode,
} from '../../../shared/ai/protocol/index.js';
import { aiEndpointsForModelType, aiModelRows } from '../../../shared/ai/models.js';
import type {
  AiEndpointConfig,
  AiModelEndpoint,
  AiModelResource,
  AiModelRow,
} from '../../../types/ai.js';

const CLIENT_MODEL_MAX_LENGTH = 120;

/** 资源视图：网关注入的资源对象里本文件读取的字段。 */
interface AiResourceView {
  ai?: AiModelResource | null;
  kind?: unknown;
}

/** 客户端请求模型名：只接受字符串并去掉首尾空白；常规精确匹配 mappings，主备只写日志。 */
export function normalizeClientModel(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

export function clientModelLabel(model: string) {
  return model.length > CLIENT_MODEL_MAX_LENGTH ? model.slice(0, CLIENT_MODEL_MAX_LENGTH) : model;
}

/** 端点对应的上游协议：语义为 Anthropic Messages 的端点才走 Anthropic。 */
export function endpointWire(endpoint: AiEndpointConfig | null | undefined) {
  return aiEndpointSemantic(endpoint) === 'anthropic' ? 'anthropic' : 'openai';
}

export function missingEndpointMessage(inbound: unknown) {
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

/**
 * 按优先级在端点列表内查找：命中模型行时只查该行有效端点（行端点，旧数据回退），
 * 否则保持资源全量端点旧行为（TTS 同时接受 OpenAI 与火山 V3）。
 */
export function findEndpointByTypes(
  ai: AiModelResource | null | undefined,
  endpointTypes: ReadonlyArray<unknown> | null | undefined,
  row: AiModelRow | null = null,
) {
  const endpoints: Array<AiEndpointConfig | AiModelEndpoint> =
    row && typeof row === 'object'
      ? Array.isArray(row.effectiveEndpoints)
        ? row.effectiveEndpoints
        : []
      : aiEndpointsOf(ai);
  for (const type of endpointTypes || []) {
    const exact = endpoints.find((item) => item?.type === type);
    if (exact) return exact;
    const semantic = endpoints.find((item) => aiEndpointSemantic(item) === type);
    if (semantic) return semantic;
  }
  return null;
}

/**
 * 端点类型列表，供 /v1/models 的 supported_endpoint_types 与 /info 使用。
 * - 模型行视图对象 → 该行有效端点类型（行端点，旧数据回退资源级/类型默认）；
 * - 有效类型字符串 → 该类型首个行的有效端点类型；
 * - 缺省 → 所有行端点类型并集；无行时回退资源端点/协议默认。
 */
export function resourceEndpointTypes(
  ai: AiModelResource | null | undefined,
  rowOrType: AiModelRow | string | null = null,
) {
  if (rowOrType && typeof rowOrType === 'object') {
    const endpoints = Array.isArray(rowOrType.effectiveEndpoints)
      ? rowOrType.effectiveEndpoints
      : [];
    return [...new Set(endpoints.map((item) => item.type))];
  }
  if (typeof rowOrType === 'string' && rowOrType) {
    return [...new Set(aiEndpointsForModelType(ai, rowOrType).map((item) => item.type))];
  }
  const rows = aiModelRows(ai);
  if (!rows.length) {
    return [...new Set(aiEndpointsOf(ai).map((item) => item.type))];
  }
  const types: string[] = [];
  for (const row of rows) {
    for (const endpoint of row.effectiveEndpoints) {
      if (endpoint?.type && !types.includes(endpoint.type)) types.push(endpoint.type);
    }
  }
  return types;
}

/** 资源是否具备可用密钥：auth=none 恒可用；其余以 ai.hasKey 为准（含有序密钥）。 */
export function isAiResourceReady(resource: AiResourceView | null | undefined) {
  if (normalizeAiAuthMode(resource?.ai?.auth) === 'none') return true;
  if (resource?.ai?.hasKey) return true;
  return resource?.kind === 'ai_model' && Boolean(resource?.ai?.hasKey);
}

export { CLIENT_MODEL_MAX_LENGTH };
