import { aiEndpointInfo, aiEndpointSemantic } from './catalog-endpoint-info.js';
import { normalizeAiModelType } from './catalog-model-info.js';
import type { AiModelResource } from '../../../types/ai.js';

interface AiCapabilityInfoEntry {
  label: string;
  group: string;
}

interface AiSceneInfoEntry {
  label: string;
  short: string;
  modelTypes: string[];
  endpoints: string[];
}

/*
 * 能力标签：输入模态、输出模态、通用能力三组。旧资源 capabilities 为空，
 * 表示“未声明”，不推断、不影响路由。
 */
export const AI_CAPABILITY_INFO: Record<string, AiCapabilityInfoEntry> = {
  text: { label: '文本', group: 'input' },
  vision: { label: '图像', group: 'input' },
  audio_in: { label: '音频', group: 'input' },
  video_in: { label: '视频', group: 'input' },
  audio_out: { label: '音频输出', group: 'output' },
  image_out: { label: '图像输出', group: 'output' },
  video_out: { label: '视频输出', group: 'output' },
  tool_call: { label: '工具调用', group: 'skill' },
  json: { label: 'JSON 输出', group: 'skill' },
  stream: { label: '流式', group: 'skill' },
  reasoning: { label: '推理', group: 'skill' },
  search: { label: '联网搜索', group: 'skill' },
  voice_clone: { label: '音色克隆', group: 'skill' },
};

/** 「多模态」由这些输入/输出模态能力组合计算得出，不作为独立字段保存。 */
export const AI_MULTIMODAL_CAPABILITIES: string[] = [
  'vision',
  'audio_in',
  'video_in',
  'audio_out',
  'image_out',
  'video_out',
];

/**
 * 聚合网关场景：一个场景只接受一组模型类型；语音场景同时接受 TTS 与 ASR，
 * 由入站路径决定命中哪种模型（/v1/audio/speech 只命中 TTS）。
 */
export const AI_AGGREGATE_SCENES: string[] = [
  'chat',
  'embedding',
  'rerank',
  'speech',
  'image',
  'video',
  'moderation',
];

export const AI_SCENE_INFO: Record<string, AiSceneInfoEntry> = {
  chat: {
    label: '对话网关',
    short: '对话',
    modelTypes: ['chat'],
    endpoints: ['/v1/messages', '/v1/chat/completions', '/v1/responses'],
  },
  embedding: {
    label: '向量网关',
    short: '向量',
    modelTypes: ['embedding'],
    endpoints: ['/v1/embeddings'],
  },
  rerank: {
    label: '重排网关',
    short: '重排',
    modelTypes: ['rerank'],
    endpoints: ['/v1/rerank'],
  },
  speech: {
    label: '语音网关',
    short: '语音',
    modelTypes: ['tts', 'asr'],
    endpoints: ['/v1/audio/speech', '/v1/audio/transcriptions'],
  },
  image: {
    label: '图像网关',
    short: '图像',
    modelTypes: ['image'],
    endpoints: ['/v1/images/generations'],
  },
  video: {
    label: '视频网关',
    short: '视频',
    modelTypes: ['video'],
    endpoints: ['/v1/videos'],
  },
  moderation: {
    label: '审核网关',
    short: '审核',
    modelTypes: ['moderation'],
    endpoints: ['/v1/moderations'],
  },
};

/** 取能力标签信息；未知能力返回 null。 */
export function aiCapabilityInfo(key: string) {
  return Object.hasOwn(AI_CAPABILITY_INFO, key) ? AI_CAPABILITY_INFO[key] : null;
}

/** 取聚合场景元数据；未知场景返回 null。 */
export function aiSceneInfo(scene: unknown) {
  const value = String(scene ?? '')
    .trim()
    .toLowerCase();
  return Object.hasOwn(AI_SCENE_INFO, value) ? AI_SCENE_INFO[value] : null;
}

/** 归一聚合场景：旧聚合缺失/未知场景按 chat 处理。 */
export function normalizeAiScene(value: unknown, fallback = 'chat') {
  const scene = String(value ?? '')
    .trim()
    .toLowerCase();
  return AI_AGGREGATE_SCENES.includes(scene) ? scene : fallback;
}

/** 场景是否接受某个模型类型；语音场景同时接受 TTS 与 ASR。 */
export function aiSceneAcceptsModelType(scene: unknown, modelType: unknown) {
  const info = aiSceneInfo(scene);
  if (!info) return false;
  return info.modelTypes.includes(normalizeAiModelType(modelType));
}

/**
 * 旧资源类型推断：端点语义 → 模型名关键词 → chat。
 * 只用于迁移和读取兜底，不参与生产路由。
 *
 * 1.32.2 旧资源只有对话端点，模型名可能恰好带有 embedding 关键词
 * （典型：openai /v1/chat/completions + bge-m3）。因此对话端点的语义
 * 必须优先于模型名关键词；否则迁移后会被推断成 embedding，与保留的
 * 对话端点冲突而无法保存。只有完全没有对话端点时，模型名关键词才会生效。
 */
export function inferAiModelType(ai: AiModelResource = {}) {
  const endpoints = Array.isArray(ai.endpoints) ? ai.endpoints : [];
  let nonChatType = '';
  for (const endpoint of endpoints) {
    const semantic = aiEndpointSemantic(endpoint);
    const info = semantic ? aiEndpointInfo(semantic) : null;
    if (!info) continue;
    if (info.modelType === 'chat') return 'chat';
    if (!nonChatType) nonChatType = info.modelType;
  }
  if (nonChatType) return nonChatType;
  const model = String(ai.model ?? '')
    .trim()
    .toLowerCase();
  if (model) {
    for (const [type, pattern] of AI_MODEL_NAME_HINTS) {
      if (pattern.test(model)) return type;
    }
  }
  return 'chat';
}

/*
 * 模型名关键词只用于旧数据推断：先判断更具体的形态（moderation / rerank），
 * 再判断 embedding / ASR / TTS / 图像 / 视频，避免 bge-reranker 被当成向量。
 */
const AI_MODEL_NAME_HINTS: [string, RegExp][] = [
  ['moderation', /moderation/],
  ['rerank', /rerank|re-rank/],
  ['embedding', /embed|bge|m3e|gte-|(^|[^a-z])e5-/],
  ['asr', /whisper|(^|[^a-z])asr([^a-z]|$)|transcri|sensevoice|paraformer/],
  ['tts', /tts|text-to-speech|speech|voice/],
  ['image', /image|dall-e|midjourney|stable-diffusion|imagen|flux/],
  ['video', /video|sora|veo|kling|runway|pika/],
];

export {
  AI_MODEL_TYPES,
  AI_MODEL_CAPABILITIES,
  AI_MODEL_TYPE_INFO,
  aiModelTypeInfo,
  normalizeAiModelType,
} from './catalog-model-info.js';

export {
  AI_BILLING_UNITS,
  AI_BILLING_UNIT_INFO,
  AI_DEFAULT_UNIT_SIZES,
  normalizeAiBillingUnit,
  aiBillingUnitInfo,
  aiDefaultBillingUnit,
  aiDefaultBillingUnitSize,
  aiBillingUnitsForModelType,
  aiBillingUnitCompatible,
} from './catalog-billing.js';
