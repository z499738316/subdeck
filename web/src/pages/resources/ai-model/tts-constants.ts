import type { JsonObject } from '@/lib/api-types';

export interface TtsProviderInfo {
  value: string;
  label: string;
  formats: readonly string[];
  baseUrl: string;
  defaults: JsonObject;
}

export const TTS_PROVIDERS: readonly TtsProviderInfo[] = [
  {
    value: 'openai',
    label: 'OpenAI',
    formats: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
    baseUrl: 'https://api.openai.com',
    defaults: { format: 'mp3' },
  },
  {
    value: 'azure',
    label: 'Azure OpenAI',
    formats: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
    baseUrl: '',
    defaults: { format: 'mp3', apiVersion: '2024-02-15-preview' },
  },
  {
    value: 'volcengine-v1',
    label: '火山引擎 v1',
    formats: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
    baseUrl: 'https://openspeech.bytedance.com',
    defaults: { format: 'mp3', sampleRate: 24000, cluster: 'volcano_tts' },
  },
  {
    value: 'volcengine-v3',
    label: '火山引擎 v3',
    formats: ['mp3', 'pcm', 'opus', 'ogg_opus'],
    baseUrl: 'https://openspeech.bytedance.com',
    defaults: {
      format: 'mp3',
      sampleRate: 24000,
      defaultVoice: 'zh_female_xiaohe_uranus_bigtts',
      resourceId: 'seed-tts-2.0',
      authMode: 'new-console',
      protocol: 'http-chunked',
    },
  },
  {
    value: 'minimax',
    label: 'MiniMax',
    formats: ['mp3', 'pcm', 'flac', 'wav'],
    baseUrl: 'https://api.minimax.chat',
    defaults: { format: 'mp3', sampleRate: 24000 },
  },
];

export const TTS_PROVIDER_MAP = Object.fromEntries(TTS_PROVIDERS.map((item) => [item.value, item]));
export const TTS_SAMPLE_RATES = [8000, 16000, 22050, 24000, 32000, 44100, 48000] as const;
export const TTS_AUTH_MODES = ['new-console', 'legacy'] as const;
export const TTS_PROTOCOLS = ['http-chunked', 'sse'] as const;

export const TTS_OWNED_KEYS = [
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
