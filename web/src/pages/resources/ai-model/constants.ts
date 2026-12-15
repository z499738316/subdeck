export * from './constants-core';
export * from './billing-constants';

/* TTS 资源级 typeConfig 规格与文案（与后端 type-config-specs 同口径）。 */
export const TTS_PROVIDERS = [
  'openai',
  'azure',
  'volcengine-v1',
  'volcengine-v3',
  'minimax',
] as const;
export type TtsProvider = (typeof TTS_PROVIDERS)[number];

export const TTS_PROVIDER_LABELS: Record<TtsProvider, string> = {
  openai: 'OpenAI',
  azure: 'Azure',
  'volcengine-v1': '火山引擎 v1',
  'volcengine-v3': '火山引擎 v3',
  minimax: 'MiniMax',
};

export const TTS_PROVIDER_FORMATS: Record<TtsProvider, readonly string[]> = {
  openai: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  azure: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  'volcengine-v1': ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  'volcengine-v3': ['mp3', 'pcm', 'opus', 'ogg_opus'],
  minimax: ['mp3', 'pcm', 'flac', 'wav'],
};

export const TTS_SAMPLE_RATES = [8000, 16000, 22050, 24000, 32000, 44100, 48000] as const;
export const TTS_AUTH_MODES = ['new-console', 'legacy'] as const;

export const TTS_PROVIDER_PLACEHOLDER = '请选择供应商';
export const TTS_PROTOCOL_HTTP_CHUNKED = 'http-chunked';
export const TTS_PROTOCOL_SSE_MESSAGE = '当前协议 sse 本版本不支持，请选择 http-chunked 后保存。';
export const TTS_PROVIDER_REQUIRED_MESSAGE = '请选择上游供应商';
export const TTS_VOICE_MAX_LENGTH = 128;
export const TTS_VOICE_TOO_LONG_MESSAGE = '默认音色不能超过 128 个字符';
export const TTS_VOICE_CONTROL_MESSAGE = '默认音色不能包含控制字符';
export const TTS_FORMAT_UNSUPPORTED_MESSAGE = '默认格式不受当前供应商支持，请重新选择';
export const TTS_SAMPLE_RATE_MESSAGE = '采样率不受支持，请重新选择';
export const TTS_AUTH_MODE_MESSAGE = '鉴权模式不受支持，请重新选择';
export const TTS_PROTOCOL_MESSAGE_PREFIX = '当前协议 ';
export const TTS_PROTOCOL_MESSAGE_SUFFIX = ' 本版本不支持，请选择 http-chunked 后保存。';
export const TTS_RESOURCE_ID_MESSAGE =
  'Resource ID 只能包含字母、数字、点、下划线、短横线，最长 64 个字符';
export const TTS_CLUSTER_MESSAGE = 'Cluster 只能包含字母、数字、点、下划线、短横线，最长 64 个字符';
export const TTS_API_VERSION_MESSAGE = 'api-version 格式应类似 2024-02-15-preview';
export const TTS_RESOURCE_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export const TTS_PROVIDER_DEFAULT_URLS: Record<TtsProvider, string> = {
  openai: 'https://api.openai.com',
  azure: '',
  'volcengine-v1': 'https://openspeech.bytedance.com',
  'volcengine-v3': 'https://openspeech.bytedance.com',
  minimax: 'https://api.minimax.chat',
};

export const TTS_FIELD_KEYS = [
  'provider',
  'defaultVoice',
  'format',
  'sampleRate',
  'authMode',
  'resourceId',
  'protocol',
  'cluster',
  'apiVersion',
] as const;
export type TtsFieldKey = (typeof TTS_FIELD_KEYS)[number];

export const TTS_FIELD_LABELS: Record<TtsFieldKey, string> = {
  provider: '上游供应商',
  defaultVoice: '默认音色',
  format: '默认格式',
  sampleRate: '采样率',
  authMode: '鉴权模式',
  resourceId: 'Resource ID',
  protocol: '协议',
  cluster: 'Cluster',
  apiVersion: 'API 版本',
};
