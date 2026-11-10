import type { AiEndpoint } from '@/lib/api-types';
import type { BillingUnit } from './billing-constants';

export const AI_MODEL_TYPE_VALUES = [
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
] as const;
export type AiModelTypeValue = (typeof AI_MODEL_TYPE_VALUES)[number];

export interface ModelTypeInfo {
  value: AiModelTypeValue;
  label: string;
  short: string;
  description: string;
  capabilities: readonly string[];
  endpointType: string;
  defaultPath: string;
  defaultMethod: string;
  defaultUnit: BillingUnit;
  scene: SceneValue;
}

export const MODEL_TYPES: readonly ModelTypeInfo[] = [
  {
    value: 'chat',
    label: '对话 / LLM',
    short: '对话',
    description: '文本对话、工具调用、推理与结构化输出',
    capabilities: [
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
    ],
    endpointType: 'anthropic',
    defaultPath: '/v1/messages',
    defaultMethod: 'POST',
    defaultUnit: 'tokens',
    scene: 'chat',
  },
  {
    value: 'embedding',
    label: '向量 / Embedding',
    short: '向量',
    description: '文本向量化，供 RAG、语义检索与聚类',
    capabilities: ['text'],
    endpointType: 'embeddings',
    defaultPath: '/v1/embeddings',
    defaultMethod: 'POST',
    defaultUnit: 'tokens',
    scene: 'embedding',
  },
  {
    value: 'rerank',
    label: '重排 / Rerank',
    short: '重排',
    description: '对召回结果二次排序，提升检索精度',
    capabilities: ['text'],
    endpointType: 'jina-rerank',
    defaultPath: '/v1/rerank',
    defaultMethod: 'POST',
    defaultUnit: 'tokens',
    scene: 'rerank',
  },
  {
    value: 'tts',
    label: '语音合成 / TTS',
    short: '语音合成',
    description: '文本转语音，音色、格式与采样率',
    capabilities: ['text', 'audio_out', 'voice_clone'],
    endpointType: 'audio-speech',
    defaultPath: '/v1/audio/speech',
    defaultMethod: 'POST',
    defaultUnit: 'characters',
    scene: 'speech',
  },
  {
    value: 'asr',
    label: '语音识别 / ASR',
    short: '语音识别',
    description: '音频转文字、说话人分离与时间戳',
    capabilities: ['audio_in', 'text'],
    endpointType: 'audio-transcription',
    defaultPath: '/v1/audio/transcriptions',
    defaultMethod: 'POST',
    defaultUnit: 'audio_seconds',
    scene: 'speech',
  },
  {
    value: 'image',
    label: '图像生成',
    short: '图像',
    description: '文生图、图生图与图像编辑',
    capabilities: ['text', 'image_out'],
    endpointType: 'image-generation',
    defaultPath: '/v1/images/generations',
    defaultMethod: 'POST',
    defaultUnit: 'images',
    scene: 'image',
  },
  {
    value: 'video',
    label: '视频生成',
    short: '视频',
    description: '文生视频、图生视频与视频编辑',
    capabilities: ['text', 'image_out', 'video_out'],
    endpointType: 'openai-video',
    defaultPath: '/v1/videos',
    defaultMethod: 'POST',
    defaultUnit: 'video_seconds',
    scene: 'video',
  },
  {
    value: 'moderation',
    label: '内容审核',
    short: '审核',
    description: '文本安全分类与风险标签',
    capabilities: ['text'],
    endpointType: 'moderation',
    defaultPath: '/v1/moderations',
    defaultMethod: 'POST',
    defaultUnit: 'tokens',
    scene: 'moderation',
  },
];

export const MODEL_TYPE_MAP: Record<string, ModelTypeInfo> = Object.fromEntries(
  MODEL_TYPES.map((item) => [item.value, item]),
);

export const CAPABILITY_GROUPS = [
  { key: 'input', label: '输入能力', capabilities: ['text', 'vision', 'audio_in', 'video_in'] },
  { key: 'output', label: '输出能力', capabilities: ['audio_out', 'image_out', 'video_out'] },
  {
    key: 'model',
    label: '模型能力',
    capabilities: ['tool_call', 'json', 'stream', 'reasoning', 'search', 'voice_clone'],
  },
] as const;

export const CAPABILITIES = [
  { value: 'text', label: '文本', group: 'input', description: '纯文本输入与输出' },
  { value: 'vision', label: '图像理解', group: 'input', description: '接收图片作为上下文' },
  { value: 'audio_in', label: '音频输入', group: 'input', description: '接收音频进行识别' },
  { value: 'video_in', label: '视频输入', group: 'input', description: '接收视频作为上下文' },
  { value: 'audio_out', label: '语音输出', group: 'output', description: '返回语音音频' },
  { value: 'image_out', label: '图像输出', group: 'output', description: '返回生成的图片' },
  { value: 'video_out', label: '视频输出', group: 'output', description: '返回生成的视频' },
  { value: 'tool_call', label: '工具调用', group: 'model', description: '支持函数/工具调用' },
  { value: 'json', label: 'JSON 输出', group: 'model', description: '结构化 JSON 响应' },
  { value: 'stream', label: '流式输出', group: 'model', description: '逐块返回生成结果' },
  { value: 'reasoning', label: '推理', group: 'model', description: '暴露推理过程或思考预算' },
  { value: 'search', label: '联网搜索', group: 'model', description: '上游自带联网检索' },
  { value: 'voice_clone', label: '音色克隆', group: 'model', description: '使用克隆音色合成' },
] as const;

export const CAPABILITY_VALUES = CAPABILITIES.map((item) => item.value);
export const CAPABILITY_MAP = Object.fromEntries(CAPABILITIES.map((item) => [item.value, item]));

export const SCENE_VALUES = [
  'chat',
  'embedding',
  'rerank',
  'speech',
  'image',
  'video',
  'moderation',
] as const;
export type SceneValue = (typeof SCENE_VALUES)[number];

export const SCENES = [
  { value: 'chat', label: '对话', description: 'AI 助手、问答与工具调用', modelTypes: ['chat'] },
  {
    value: 'embedding',
    label: '向量检索',
    description: 'RAG、语义搜索与聚类',
    modelTypes: ['embedding'],
  },
  { value: 'rerank', label: '结果重排', description: '检索结果二次排序', modelTypes: ['rerank'] },
  {
    value: 'speech',
    label: '语音',
    description: '语音合成与语音识别',
    modelTypes: ['tts', 'asr'],
  },
  { value: 'image', label: '图像', description: '文生图、图生图与编辑', modelTypes: ['image'] },
  { value: 'video', label: '视频', description: '文生视频与视频编辑', modelTypes: ['video'] },
  {
    value: 'moderation',
    label: '内容审核',
    description: '安全分类与风险标签',
    modelTypes: ['moderation'],
  },
] as const;

export const CHAT_ENDPOINT_TYPES = [
  'openai',
  'openai-response',
  'openai-response-compact',
  'anthropic',
] as const;

export const ENDPOINT_TYPES = [
  { value: 'openai', label: 'OpenAI Chat Completions', path: '/v1/chat/completions' },
  { value: 'openai-response', label: 'OpenAI Responses', path: '/v1/responses' },
  {
    value: 'openai-response-compact',
    label: 'OpenAI Responses Compact',
    path: '/v1/responses/compact',
  },
  { value: 'anthropic', label: 'Anthropic Messages', path: '/v1/messages' },
  { value: 'embeddings', label: 'OpenAI Embeddings', path: '/v1/embeddings' },
  { value: 'jina-rerank', label: 'Jina Rerank', path: '/v1/rerank' },
  { value: 'audio-speech', label: 'OpenAI Audio Speech', path: '/v1/audio/speech' },
  {
    value: 'audio-transcription',
    label: 'OpenAI Audio Transcriptions',
    path: '/v1/audio/transcriptions',
  },
  { value: 'image-generation', label: 'OpenAI Image Generation', path: '/v1/images/generations' },
  { value: 'openai-video', label: 'OpenAI Video', path: '/v1/videos' },
  { value: 'moderation', label: 'OpenAI Moderation', path: '/v1/moderations' },
] as const;

export const ENDPOINT_TYPE_MAP = Object.fromEntries(
  ENDPOINT_TYPES.map((item) => [item.value, item]),
);

export const AUTH_OPTIONS = [
  { value: 'auto', label: '自动鉴权', hint: 'Anthropic 使用 x-api-key，OpenAI 系使用 Bearer' },
  { value: 'none', label: '上游不需要鉴权', hint: '不发送任何鉴权头，适用于内网模型' },
] as const;

export const THINKING_OPTIONS = [
  { value: 'auto', label: '自动', hint: '由上游与模型能力决定' },
  { value: 'always', label: '始终开启', hint: '请求中始终携带 thinking 参数' },
  { value: 'never', label: '关闭', hint: '不携带 thinking 参数' },
] as const;

export function modelTypeInfo(value: string | null | undefined): ModelTypeInfo | undefined {
  return MODEL_TYPE_MAP[String(value ?? '').trim()] as ModelTypeInfo | undefined;
}

export function normalizeModelType(value: string | null | undefined): AiModelTypeValue {
  const text = String(value ?? '').trim();
  return (AI_MODEL_TYPE_VALUES as readonly string[]).includes(text)
    ? (text as AiModelTypeValue)
    : 'chat';
}

export function modelTypeAllowsMultiple(value: string): boolean {
  return normalizeModelType(value) === 'chat';
}

export function allowedCapabilities(value: string): readonly string[] {
  return modelTypeInfo(value)?.capabilities ?? [];
}

export function isCapabilityAllowed(modelType: string, capability: string): boolean {
  return allowedCapabilities(modelType).includes(capability);
}

export function isCapabilityDisabledReason(modelType: string, capability: string): string {
  const info = modelTypeInfo(modelType);
  const label = CAPABILITY_MAP[capability]?.label ?? capability;
  return `「${info?.label ?? modelType}」不支持${label}；切换模型类型后可选择`;
}

export interface EndpointValue {
  type: string;
  path: string;
  method: 'POST' | 'GET';
}

export function defaultEndpointsFor(modelType: string, protocol = 'anthropic'): EndpointValue[] {
  const info = modelTypeInfo(modelType);
  if (!info) return [];
  const method: 'POST' | 'GET' = info.defaultMethod === 'GET' ? 'GET' : 'POST';
  if (info.value === 'chat') {
    const type = protocol === 'openai' ? 'openai' : 'anthropic';
    const chosen = ENDPOINT_TYPES.find((item) => item.value === type) ?? ENDPOINT_TYPES[3];
    return [{ type: chosen.value, path: chosen.path, method }];
  }
  return [{ type: info.endpointType, path: info.defaultPath, method }];
}

export function endpointTypeOptionsFor(
  modelType: string,
  endpoints: AiEndpoint[],
): { value: string; label: string }[] {
  const allowed = modelTypeAllowsMultiple(modelType)
    ? [...CHAT_ENDPOINT_TYPES]
    : modelTypeInfo(modelType)?.endpointType
      ? [modelTypeInfo(modelType)?.endpointType as string]
      : [];
  const custom = endpoints
    .map((endpoint) => endpoint.type)
    .filter((type) => type && !(ENDPOINT_TYPE_MAP as Record<string, unknown>)[type]);
  const values = [...new Set([...allowed, ...custom])];
  return values.map((value) => ({
    value,
    label:
      ENDPOINT_TYPE_MAP[value as keyof typeof ENDPOINT_TYPE_MAP]?.label ?? `${value}（自定义）`,
  }));
}
