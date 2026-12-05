/*
 * AI 端点目录（内置类型/短名/默认路径/语义判断）：ai-endpoints.ts 的纯数据层。
 * 由 ai-endpoints.ts 再导出，调用方仍从 '@/lib/ai-endpoints' 取用。
 */
/** 归一后的端点（表单/展示用）：name/type/path/method 必填，method 归一 POST/GET。 */
export interface AiEndpoint {
  name: string;
  type: string;
  path: string;
  method: 'GET' | 'POST';
}

export const AI_CHAT_ENDPOINT_TYPES = [
  'openai',
  'openai-response',
  'openai-response-compact',
  'anthropic',
] as const;

export interface AiEndpointInfo {
  value: string;
  label: string;
  short: string;
  protocol: 'openai' | 'anthropic';
  modelType: string;
  defaultPath: string;
  defaultMethod: 'POST' | 'GET';
}

export const AI_ENDPOINT_INFO: Record<string, AiEndpointInfo> = {
  openai: {
    value: 'openai',
    label: 'OpenAI Chat Completions',
    short: 'Chat',
    protocol: 'openai',
    modelType: 'chat',
    defaultPath: '/v1/chat/completions',
    defaultMethod: 'POST',
  },
  'openai-response': {
    value: 'openai-response',
    label: 'OpenAI Responses',
    short: 'Responses',
    protocol: 'openai',
    modelType: 'chat',
    defaultPath: '/v1/responses',
    defaultMethod: 'POST',
  },
  'openai-response-compact': {
    value: 'openai-response-compact',
    label: 'OpenAI Responses Compact',
    short: 'Responses Compact',
    protocol: 'openai',
    modelType: 'chat',
    defaultPath: '/v1/responses/compact',
    defaultMethod: 'POST',
  },
  anthropic: {
    value: 'anthropic',
    label: 'Anthropic Messages',
    short: 'Anthropic',
    protocol: 'anthropic',
    modelType: 'chat',
    defaultPath: '/v1/messages',
    defaultMethod: 'POST',
  },
  embeddings: {
    value: 'embeddings',
    label: 'OpenAI Embeddings',
    short: 'Embeddings',
    protocol: 'openai',
    modelType: 'embedding',
    defaultPath: '/v1/embeddings',
    defaultMethod: 'POST',
  },
  'jina-rerank': {
    value: 'jina-rerank',
    label: 'Jina Rerank',
    short: 'Rerank',
    protocol: 'openai',
    modelType: 'rerank',
    defaultPath: '/v1/rerank',
    defaultMethod: 'POST',
  },
  'audio-speech': {
    value: 'audio-speech',
    label: 'OpenAI Audio Speech',
    short: 'Speech',
    protocol: 'openai',
    modelType: 'tts',
    defaultPath: '/v1/audio/speech',
    defaultMethod: 'POST',
  },
  'audio-transcription': {
    value: 'audio-transcription',
    label: 'OpenAI Audio Transcriptions',
    short: 'Transcriptions',
    protocol: 'openai',
    modelType: 'asr',
    defaultPath: '/v1/audio/transcriptions',
    defaultMethod: 'POST',
  },
  'image-generation': {
    value: 'image-generation',
    label: 'OpenAI Image Generation',
    short: 'Images',
    protocol: 'openai',
    modelType: 'image',
    defaultPath: '/v1/images/generations',
    defaultMethod: 'POST',
  },
  'openai-video': {
    value: 'openai-video',
    label: 'OpenAI Video',
    short: 'Video',
    protocol: 'openai',
    modelType: 'video',
    defaultPath: '/v1/videos',
    defaultMethod: 'POST',
  },
  moderation: {
    value: 'moderation',
    label: 'OpenAI Moderation',
    short: 'Moderation',
    protocol: 'openai',
    modelType: 'moderation',
    defaultPath: '/v1/moderations',
    defaultMethod: 'POST',
  },
};

/** 8 类模型的有效类型 → 唯一非对话端点（chat 由 4 类对话协议组成）。 */
export const AI_MODEL_TYPE_ENDPOINT: Record<string, string> = {
  chat: '',
  embedding: 'embeddings',
  rerank: 'jina-rerank',
  tts: 'audio-speech',
  asr: 'audio-transcription',
  image: 'image-generation',
  video: 'openai-video',
  moderation: 'moderation',
};

export const AI_ENDPOINT_SHORT: Record<string, string> = Object.fromEntries(
  Object.values(AI_ENDPOINT_INFO).map((item) => [item.value, item.short]),
);

export function aiEndpointInfo(type: string | null | undefined): AiEndpointInfo | null {
  const value = String(type ?? '').trim();
  return Object.hasOwn(AI_ENDPOINT_INFO, value) ? AI_ENDPOINT_INFO[value] : null;
}

export function endpointTypeShort(type: string): string {
  return AI_ENDPOINT_SHORT[type] ?? type;
}

export function endpointTypeLabel(type: string): string {
  return aiEndpointInfo(type)?.label ?? type;
}

/** 端点显示名默认值：内置短名 → 类型本身。 */
export function endpointDefaultName(type: string): string {
  const value = String(type ?? '').trim();
  return AI_ENDPOINT_SHORT[value] ?? value;
}

/**
 * 端点对应的标准入站语义：内置类型直接返回；自定义类型按路径后缀优先、
 * 类型名关键词兜底。返回 null 表示无法判断协议。
 */
export function endpointSemanticOf(endpoint: AiEndpoint): string | null {
  const type = String(endpoint?.type ?? '').trim();
  if (Object.hasOwn(AI_ENDPOINT_INFO, type)) return type;
  if (type.toLowerCase() === 'volc-tts') return null;
  const rawPath = String(endpoint?.path ?? '').trim();
  const path = rawPath ? `/${rawPath.replace(/^\/+/, '').replace(/\/+$/, '')}`.toLowerCase() : '';
  const byPath: [string, string][] = [
    ['/responses/compact', 'openai-response-compact'],
    ['/responses', 'openai-response'],
    ['/chat/completions', 'openai'],
    ['/messages/count_tokens', 'anthropic'],
    ['/messages', 'anthropic'],
    ['/embeddings', 'embeddings'],
    ['/rerank', 'jina-rerank'],
    ['/audio/speech', 'audio-speech'],
    ['/audio/transcriptions', 'audio-transcription'],
    ['/images/generations', 'image-generation'],
    ['/videos', 'openai-video'],
    ['/moderations', 'moderation'],
  ];
  for (const [suffix, semantic] of byPath) {
    if (path.endsWith(suffix)) return semantic;
  }
  return semanticFromName(type.toLowerCase());
}

function semanticFromName(name: string): string | null {
  if (name.includes('compact')) return 'openai-response-compact';
  if (name.includes('response')) return 'openai-response';
  if (name.includes('anthropic') || name.includes('claude') || name.includes('messages')) {
    return 'anthropic';
  }
  if (name.includes('moderation')) return 'moderation';
  if (name.includes('rerank') || name.includes('re-rank')) return 'jina-rerank';
  if (name.includes('embed')) return 'embeddings';
  if (name.includes('transcri') || name.includes('whisper') || name.includes('asr')) {
    return 'audio-transcription';
  }
  if (name.includes('speech') || name.includes('tts')) return 'audio-speech';
  if (name.includes('image')) return 'image-generation';
  if (name.includes('video') || name.includes('sora') || name.includes('veo')) {
    return 'openai-video';
  }
  if (name.includes('openai') || name.includes('chat') || name.includes('completion')) {
    return 'openai';
  }
  return null;
}
