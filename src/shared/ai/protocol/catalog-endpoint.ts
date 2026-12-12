import { AI_ENDPOINT_TYPES, aiEndpointInfo, aiEndpointSemantic } from './catalog-endpoint-info.js';
import { aiModelTypeInfo, normalizeAiModelType } from './catalog-model-info.js';
import type { AiEndpointConfig, AiModelResource } from '../../../types/ai.js';

/*
 * 端点类型与 new-api 的 Endpoint Type 对齐：
 * - openai：OpenAI Chat Completions；
 * - openai-response：OpenAI Responses；
 * - openai-response-compact：OpenAI Responses Compact；
 * - anthropic：Anthropic Messages；
 * - embeddings：OpenAI Embeddings；
 * - jina-rerank：Jina Rerank；
 * - audio-speech：OpenAI Audio Speech（TTS）；上游供应商由 typeConfig.provider 决定；
 * - audio-transcription：OpenAI Audio Transcriptions（ASR）；
 * - image-generation：OpenAI Image Generation；
 * - openai-video：OpenAI Video（视频创建/查询/下载）；
 * - moderation：OpenAI Moderation。
 * 一个模型资源可以同时配置多条对话端点，客户端调用哪种入站接口，就按对应
 * 端点直通；网关只在 Chat Completions <-> Anthropic Messages 之间转换。
 * 非对话类型只允许一条端点，统一走 OpenAI 风格 Bearer 鉴权。
 */
export const AI_ENDPOINT_METHODS: string[] = ['POST', 'GET'];

/*
 * AI 上游可写入的鉴权模式只有两种：
 * - auto：按本次实际端点的协议选择鉴权头（Anthropic → x-api-key，OpenAI 系 → Bearer）；
 * - none：上游不需要鉴权，任何鉴权头都不发送。
 * x-api-key / bearer 是 1.27 及更早版本的旧值，读取、保存与版本恢复时统一归一为 auto。
 */
export const AI_AUTH_MODES: string[] = ['auto', 'none'];

/**
 * 归一 AI 鉴权模式：仅精确的小写 none 保留，其余旧值、空值与未知值统一为 auto。
 * value 缺失（undefined / null）时使用 fallback，编辑场景由调用方传入当前生效值。
 */
export function normalizeAiAuthMode(value: unknown, fallback = 'auto') {
  const chosen = value === undefined || value === null ? fallback : value;
  return String(chosen ?? '').trim() === 'none' ? 'none' : 'auto';
}

// 端点数量上限：四个内置类型之外仍可追加自定义类型，避免无上限配置拖慢
// 测试连接与故障转移。
export const AI_ENDPOINT_MAX = 16;

// 自定义类型名会出现在 /v1/models 的 supported_endpoint_types 中，只允许
// 便于在 JSON、URL 和界面里安全展示的字符。
export const AI_ENDPOINT_TYPE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

/** 老资源只有 protocol 时，按协议派生一条默认端点（含展示名）。 */
export function defaultAiEndpoints(protocol: unknown = 'anthropic') {
  const type = protocol === 'openai' ? 'openai' : 'anthropic';
  const info = aiEndpointInfo(type);
  // 内置协议恒有端点信息；缺失只可能来自表被破坏，与迁移前读空对象抛错同样不可达。
  if (!info) throw new Error(`未知端点类型 ${type}`);
  return [{ name: info.short, type, path: info.defaultPath, method: info.defaultMethod }];
}

/**
 * 按模型类型派生默认端点：chat 沿用 protocol（默认 Anthropic Messages），
 * 非对话类型使用各自的唯一端点。返回新对象，调用方可安全修改。
 */
export function defaultAiEndpointsForModelType(
  modelType: unknown,
  protocol: unknown = 'anthropic',
) {
  const type = normalizeAiModelType(modelType);
  if (type === 'chat') return defaultAiEndpoints(protocol);
  const info = aiModelTypeInfo(type);
  if (!info) throw new Error(`未知模型类型 ${type}`);
  const endpointInfo = aiEndpointInfo(info.defaultEndpointType);
  if (!endpointInfo) throw new Error(`未知端点类型 ${info.defaultEndpointType}`);
  return [
    {
      name: endpointInfo.short,
      type: info.defaultEndpointType,
      path: endpointInfo.defaultPath,
      method: endpointInfo.defaultMethod,
    },
  ];
}

/** 端点（或端点语义）与模型类型是否兼容。 */
export function aiEndpointCompatibleWithModelType(
  modelType: unknown,
  endpointOrSemantic: AiEndpointConfig | string | null | undefined,
) {
  const type = normalizeAiModelType(modelType);
  const semantic =
    typeof endpointOrSemantic === 'string'
      ? aiEndpointSemantic({ type: endpointOrSemantic })
      : aiEndpointSemantic(endpointOrSemantic);
  if (!semantic) return false;
  const info = aiModelTypeInfo(type);
  return Boolean(info && info.allowedEndpointTypes.includes(semantic));
}

/** chat 允许多条端点；非对话类型只允许 1 条。 */
export function aiModelTypeAllowsMultipleEndpoints(modelType: unknown) {
  return normalizeAiModelType(modelType) === 'chat';
}

/**
 * 归一化端点类型名。内置的四个 new-api 类型名固定为小写；自定义类型保留
 * 用户输入，只校验字符与长度。返回 { value } 或 { error }。
 */
export function normalizeAiEndpointType(value: unknown) {
  const type = String(value ?? '').trim();
  if (!type) return { error: '端点类型不能为空' };
  if (type.length > 64) return { error: '端点类型不能超过 64 个字符' };
  if (!AI_ENDPOINT_TYPE_RE.test(type)) {
    return { error: '端点类型只能包含字母、数字、点、下划线、冒号与连字符' };
  }
  const lower = type.toLowerCase();
  // 1.34.0 起 TTS 端点统一为 audio-speech，供应商由 typeConfig.provider 决定。
  // 旧 volc-tts 端点属于未发布的单厂商结构，不做读取归一，直接拒绝。
  if (lower === 'volc-tts') {
    return {
      error:
        '端点类型 volc-tts 停用；TTS 统一使用 audio-speech，并由 typeConfig.provider 选择供应商',
    };
  }
  return { value: AI_ENDPOINT_TYPES.includes(lower) ? lower : type };
}

/** 从端点集合推导兼容旧逻辑的单协议字段（有 Anthropic 语义端点即为 anthropic）。 */
export function aiEndpointProtocol(endpoints: unknown, fallback: unknown = 'anthropic') {
  const semantics = new Set(
    (Array.isArray(endpoints) ? endpoints : [])
      .map((item) => aiEndpointSemantic(item))
      .filter(Boolean),
  );
  if (semantics.has('anthropic')) return 'anthropic';
  if (semantics.size) return 'openai';
  return fallback === 'openai' ? 'openai' : 'anthropic';
}

/** 取资源的端点列表；老数据按 ai.protocol 派生。 */
export function aiEndpointsOf(ai: AiModelResource | null | undefined) {
  return Array.isArray(ai?.endpoints) && ai.endpoints.length
    ? ai.endpoints
    : defaultAiEndpoints(ai?.protocol);
}

/**
 * 按端点类型取配置，未配置时返回 null。
 * 先精确匹配类型名；没有时按端点语义匹配，让自定义类型（如 deepseek +
 * anthropic/v1/messages）也能服务对应的入站接口。
 */
export function findAiEndpoint(ai: AiModelResource | null | undefined, type: string) {
  const endpoints = aiEndpointsOf(ai);
  const exact = endpoints.find((item) => item?.type === type);
  if (exact) return exact;
  return endpoints.find((item) => aiEndpointSemantic(item) === type) || null;
}

export {
  AI_ENDPOINT_TYPES,
  AI_ENDPOINT_INFO,
  aiEndpointInfo,
  aiEndpointSemantic,
  aiEndpointTypeFromPath,
} from './catalog-endpoint-info.js';

export {
  buildAiEndpointUrl,
  buildCountTokensEndpointPath,
  buildAiEndpoint,
  defaultAnthropicVersion,
} from './catalog-url.js';
