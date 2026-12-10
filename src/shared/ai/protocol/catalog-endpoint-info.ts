import type { AiEndpointConfig } from '../../../types/ai.js';

/*
 * 端点类型目录（叶子模块）：类型枚举、内置端点元数据与端点语义归一。
 *
 * catalog-model / catalog-endpoint / catalog-url 都需要这份目录；单独下沉到
 * 叶子模块，任何依赖方都不必反向 import catalog-endpoint，避免循环依赖。
 */

export const AI_ENDPOINT_TYPES: string[] = [
  'openai',
  'openai-response',
  'openai-response-compact',
  'anthropic',
  'embeddings',
  'jina-rerank',
  'audio-speech',
  'audio-transcription',
  'image-generation',
  'openai-video',
  'moderation',
];

interface AiEndpointInfoEntry {
  label: string;
  short: string;
  protocol: string;
  modelType: string;
  defaultPath: string;
  defaultMethod: string;
}

export const AI_ENDPOINT_INFO: Record<string, AiEndpointInfoEntry> = {
  openai: {
    label: 'OpenAI Chat Completions',
    short: 'Chat',
    protocol: 'openai',
    modelType: 'chat',
    defaultPath: '/v1/chat/completions',
    defaultMethod: 'POST',
  },
  'openai-response': {
    label: 'OpenAI Responses',
    short: 'Responses',
    protocol: 'openai',
    modelType: 'chat',
    defaultPath: '/v1/responses',
    defaultMethod: 'POST',
  },
  'openai-response-compact': {
    label: 'OpenAI Responses Compact',
    short: 'Responses Compact',
    protocol: 'openai',
    modelType: 'chat',
    defaultPath: '/v1/responses/compact',
    defaultMethod: 'POST',
  },
  anthropic: {
    label: 'Anthropic Messages',
    short: 'Anthropic',
    protocol: 'anthropic',
    modelType: 'chat',
    defaultPath: '/v1/messages',
    defaultMethod: 'POST',
  },
  embeddings: {
    label: 'OpenAI Embeddings',
    short: 'Embeddings',
    protocol: 'openai',
    modelType: 'embedding',
    defaultPath: '/v1/embeddings',
    defaultMethod: 'POST',
  },
  'jina-rerank': {
    label: 'Jina Rerank',
    short: 'Rerank',
    protocol: 'openai',
    modelType: 'rerank',
    defaultPath: '/v1/rerank',
    defaultMethod: 'POST',
  },
  'audio-speech': {
    label: 'OpenAI Audio Speech',
    short: 'Speech',
    protocol: 'openai',
    modelType: 'tts',
    defaultPath: '/v1/audio/speech',
    defaultMethod: 'POST',
  },
  'audio-transcription': {
    label: 'OpenAI Audio Transcriptions',
    short: 'Transcriptions',
    protocol: 'openai',
    modelType: 'asr',
    defaultPath: '/v1/audio/transcriptions',
    defaultMethod: 'POST',
  },
  'image-generation': {
    label: 'OpenAI Image Generation',
    short: 'Images',
    protocol: 'openai',
    modelType: 'image',
    defaultPath: '/v1/images/generations',
    defaultMethod: 'POST',
  },
  'openai-video': {
    label: 'OpenAI Video',
    short: 'Video',
    protocol: 'openai',
    modelType: 'video',
    defaultPath: '/v1/videos',
    defaultMethod: 'POST',
  },
  moderation: {
    label: 'OpenAI Moderation',
    short: 'Moderation',
    protocol: 'openai',
    modelType: 'moderation',
    defaultPath: '/v1/moderations',
    defaultMethod: 'POST',
  },
};

/**
 * 端点路径后缀 → 内置端点类型（长后缀优先）。
 * 与 aiEndpointSemantic 的路径识别保持一致，并补上 count_tokens 等可显式保存的路径。
 */
const ENDPOINT_PATH_TYPES: [string, string][] = [
  ['/responses/compact', 'openai-response-compact'],
  ['/messages/count_tokens', 'anthropic'],
  ['/audio/transcriptions', 'audio-transcription'],
  ['/images/generations', 'image-generation'],
  ['/chat/completions', 'openai'],
  ['/audio/speech', 'audio-speech'],
  ['/responses', 'openai-response'],
  ['/embeddings', 'embeddings'],
  ['/moderations', 'moderation'],
  ['/messages', 'anthropic'],
  ['/rerank', 'jina-rerank'],
  ['/videos', 'openai-video'],
];

/**
 * 取内置端点信息。只认对象自身的键，避免自定义类型名恰好是
 * constructor / __proto__ 时命中原型属性。
 */
export function aiEndpointInfo(type: string) {
  return Object.hasOwn(AI_ENDPOINT_INFO, type) ? AI_ENDPOINT_INFO[type] : null;
}

/**
 * 端点对应的标准入站语义。与 new-api 的 Endpoint Type 对齐：
 * - 内置类型直接返回自身；
 * - 自定义类型先看路径后缀（例如 deepseek + anthropic/v1/messages）；
 * - 路径无法判断时，再按类型名关键词兜底（例如 my-claude-gateway）。
 * 返回 null 表示无法判断协议，保存时会被拒绝。
 */
export function aiEndpointSemantic(endpoint: AiEndpointConfig | null | undefined) {
  const type = String(endpoint?.type ?? '').trim();
  if (AI_ENDPOINT_TYPES.includes(type)) return type;

  const rawPath = String(endpoint?.path ?? '').trim();
  const path = rawPath ? `/${rawPath.replace(/^\/+/, '').replace(/\/+$/, '')}`.toLowerCase() : '';
  // 旧单厂商端点不做语义归一：否则 type 里的 “tts” 会被关键词兜底成
  // audio-speech，绕过“保存拒绝 + 重存提示”的契约。
  if (type.toLowerCase() === 'volc-tts') return null;
  return semanticFromPath(path) || semanticFromName(type.toLowerCase());
}

/**
 * 路径后缀 → 端点类型（01 §3.3.2 冻结顺序：从长到短）。
 * 任意自定义前缀均可；无法识别返回 null，由调用方提示在 JSON 中补 type。
 * 不区分大小写，忽略查询串/锚点后的纯路径比较。
 */
export function aiEndpointTypeFromPath(value: unknown) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const path = `/${raw.replace(/^\/+/, '').split(/[?#]/)[0].replace(/\/+$/, '')}`.toLowerCase();
  for (const [suffix, type] of ENDPOINT_PATH_TYPES) {
    if (path.endsWith(suffix)) return type;
  }
  return null;
}

function semanticFromPath(path: string) {
  if (path.endsWith('/responses/compact')) return 'openai-response-compact';
  if (path.endsWith('/responses')) return 'openai-response';
  if (path.endsWith('/chat/completions')) return 'openai';
  if (path.endsWith('/messages/count_tokens')) return 'anthropic';
  if (path.endsWith('/messages')) return 'anthropic';
  if (path.endsWith('/audio/speech')) return 'audio-speech';
  // 只支持 transcriptions；/audio/translations 不在 Subdeck 的网关契约内。
  if (path.endsWith('/audio/transcriptions')) return 'audio-transcription';
  if (path.endsWith('/embeddings')) return 'embeddings';
  if (path.endsWith('/rerank')) return 'jina-rerank';
  if (path.endsWith('/images/generations')) return 'image-generation';
  if (path.endsWith('/videos')) return 'openai-video';
  if (path.endsWith('/moderations')) return 'moderation';
  return null;
}

function semanticFromName(name: string) {
  if (name.includes('compact')) return 'openai-response-compact';
  if (name.includes('response')) return 'openai-response';
  if (name.includes('anthropic') || name.includes('claude') || name.includes('messages')) {
    return 'anthropic';
  }
  // 非对话端点可能被写成自定义类型名；这些关键词必须排在 openai 兜底之前。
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
