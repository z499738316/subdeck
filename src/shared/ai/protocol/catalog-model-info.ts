/*
 * 模型类型目录（叶子模块）：常量与纯查表函数。
 *
 * catalog-model / catalog-endpoint / catalog-billing 都依赖这份目录；
 * 单独下沉到叶子模块，避免三者互相 import 形成循环依赖。
 */

export const AI_MODEL_TYPES: string[] = [
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
];

export const AI_MODEL_CAPABILITIES: string[] = [
  'text',
  'vision',
  'audio_in',
  'video_in',
  'audio_out',
  'image_out',
  'video_out',
  'tool_call',
  'json',
  'stream',
  'reasoning',
  'search',
  'voice_clone',
];

interface AiModelTypeInfoEntry {
  label: string;
  short: string;
  description: string;
  icon: string;
  defaultEndpointType: string;
  allowedEndpointTypes: string[];
  allowedCapabilities: string[];
  defaultPricingUnit: string;
  scene: string;
}

/**
 * 模型任务类型的元数据：默认端点、允许能力、默认计费单位与聚合场景。
 * 非对话类型只允许一条端点；chat 保留四条对话端点并允许自定义类型。
 */
export const AI_MODEL_TYPE_INFO: Record<string, AiModelTypeInfoEntry> = {
  chat: {
    label: '对话 / LLM',
    short: '对话',
    description: '文本对话、工具调用、推理与结构化输出',
    icon: 'sparkles',
    defaultEndpointType: 'anthropic',
    allowedEndpointTypes: ['openai', 'openai-response', 'openai-response-compact', 'anthropic'],
    allowedCapabilities: [...AI_MODEL_CAPABILITIES],
    defaultPricingUnit: 'tokens',
    scene: 'chat',
  },
  embedding: {
    label: '向量 / Embedding',
    short: '向量',
    description: '文本向量化，供 RAG、语义检索与聚类',
    icon: 'database',
    defaultEndpointType: 'embeddings',
    allowedEndpointTypes: ['embeddings'],
    allowedCapabilities: ['text'],
    defaultPricingUnit: 'tokens',
    scene: 'embedding',
  },
  rerank: {
    label: '重排 / Rerank',
    short: '重排',
    description: '对召回结果二次排序，提升检索精度',
    icon: 'list',
    defaultEndpointType: 'jina-rerank',
    allowedEndpointTypes: ['jina-rerank'],
    allowedCapabilities: ['text'],
    defaultPricingUnit: 'tokens',
    scene: 'rerank',
  },
  tts: {
    label: '语音合成 / TTS',
    short: '语音合成',
    description: '文本转语音，音色、格式与采样率',
    icon: 'play',
    defaultEndpointType: 'audio-speech',
    allowedEndpointTypes: ['audio-speech'],
    allowedCapabilities: ['text', 'audio_out', 'voice_clone'],
    defaultPricingUnit: 'characters',
    scene: 'speech',
  },
  asr: {
    label: '语音识别 / ASR',
    short: '语音识别',
    description: '音频转文字、说话人分离与时间戳',
    icon: 'scroll',
    defaultEndpointType: 'audio-transcription',
    allowedEndpointTypes: ['audio-transcription'],
    allowedCapabilities: ['audio_in', 'text'],
    defaultPricingUnit: 'audio_seconds',
    scene: 'speech',
  },
  image: {
    label: '图像生成',
    short: '图像',
    description: '文生图、图生图与图像编辑',
    icon: 'folder',
    defaultEndpointType: 'image-generation',
    allowedEndpointTypes: ['image-generation'],
    allowedCapabilities: ['text', 'image_out'],
    defaultPricingUnit: 'images',
    scene: 'image',
  },
  video: {
    label: '视频生成',
    short: '视频',
    description: '文生视频、图生视频与视频编辑',
    icon: 'tv',
    defaultEndpointType: 'openai-video',
    allowedEndpointTypes: ['openai-video'],
    allowedCapabilities: ['text', 'image_out', 'video_out'],
    defaultPricingUnit: 'video_seconds',
    scene: 'video',
  },
  moderation: {
    label: '内容审核',
    short: '审核',
    description: '文本安全分类与风险标签',
    icon: 'shield',
    defaultEndpointType: 'moderation',
    allowedEndpointTypes: ['moderation'],
    allowedCapabilities: ['text'],
    defaultPricingUnit: 'tokens',
    scene: 'moderation',
  },
};

/** 取模型类型元数据；未知类型返回 null。 */
export function aiModelTypeInfo(type: unknown) {
  const value = String(type ?? '')
    .trim()
    .toLowerCase();
  return Object.hasOwn(AI_MODEL_TYPE_INFO, value) ? AI_MODEL_TYPE_INFO[value] : null;
}

/** 归一模型类型：只接受 8 个枚举值，其余回退到 fallback（默认 chat）。 */
export function normalizeAiModelType(value: unknown, fallback = 'chat') {
  const type = String(value ?? '')
    .trim()
    .toLowerCase();
  return AI_MODEL_TYPES.includes(type) ? type : fallback;
}
