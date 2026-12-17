/*
 * AI 模型类型专属配置（typeConfig）规格与 TTS provider 默认值（S4-4 从 src/resources.js 搬移）。
 * src/resources.js 以同名再导出 TTS_LEGACY_TYPE_CONFIG_KEYS。
 */

/*
 * 类型专属配置（typeConfig）的字段白名单与范围（见 01-requirements §F-P0-03）。
 * 只保存已定义字段，未知字段忽略；范围外的值拒绝保存并指向具体字段。
 */
export const AI_TYPE_CONFIG_SPECS = {
  embedding: {
    dimensions: { kind: 'int', min: 1, max: 65536, label: '向量维度' },
    maxInputTokens: { kind: 'int', min: 1, max: 1000000, label: '最大输入 tokens' },
  },
  rerank: {
    maxDocuments: { kind: 'int', min: 1, max: 10000, label: '最大文档数' },
  },
  tts: {
    // 多 provider TTS 渠道配置。旧 voices/formats/sampleRates/strictVoices/speaker
    // 已删除，不再读取、渲染或写回。
    provider: {
      kind: 'select',
      values: ['openai', 'azure', 'volcengine-v1', 'volcengine-v3', 'minimax'],
      label: '上游供应商',
    },
    defaultVoice: { kind: 'text', maxLength: 128, label: '默认音色' },
    format: {
      kind: 'select',
      values: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm', 'ogg_opus'],
      label: '默认格式',
    },
    sampleRate: {
      kind: 'select',
      values: [8000, 16000, 22050, 24000, 32000, 44100, 48000],
      label: '采样率',
    },
    authMode: {
      kind: 'select',
      values: ['new-console', 'legacy'],
      label: '鉴权模式',
    },
    resourceId: {
      kind: 'text',
      maxLength: 64,
      pattern: /^[A-Za-z0-9._-]+$/,
      patternMessage: 'Resource ID 只能包含字母、数字、点、下划线、短横线，最长 64 个字符',
      label: 'Resource ID',
    },
    protocol: {
      kind: 'select',
      // 本批仅支持 http-chunked；sse 不开放为可选项（A28 不实现）。
      values: ['http-chunked'],
      label: '协议',
    },
    cluster: {
      kind: 'text',
      maxLength: 64,
      pattern: /^[A-Za-z0-9._-]+$/,
      patternMessage: 'Cluster 只能包含字母、数字、点、下划线、短横线，最长 64 个字符',
      label: 'Cluster',
    },
    apiVersion: {
      kind: 'text',
      maxLength: 64,
      pattern: /^[A-Za-z0-9._-]+$/,
      patternMessage: 'api-version 格式应类似 2024-02-15-preview',
      label: 'API 版本',
    },
  },
  asr: {
    languages: { kind: 'stringList', maxItems: 50, maxLength: 64, label: '语言列表' },
    formats: {
      kind: 'enumList',
      values: ['mp3', 'wav', 'm4a', 'webm', 'ogg', 'flac'],
      label: '音频格式',
    },
    diarization: { kind: 'bool', label: '说话人分离' },
    timestamps: { kind: 'bool', label: '时间戳' },
  },
  image: {
    sizes: { kind: 'stringList', maxItems: 20, maxLength: 64, label: '图像尺寸' },
    maxImages: { kind: 'int', min: 1, max: 10, label: '最大图片数' },
  },
  video: {
    durations: {
      kind: 'intList',
      min: 1,
      max: 60,
      maxItems: 20,
      label: '视频时长',
    },
    sizes: { kind: 'stringList', maxItems: 20, maxLength: 64, label: '视频尺寸' },
  },
  moderation: {
    categories: { kind: 'stringList', maxItems: 20, maxLength: 64, label: '审核分类' },
  },
};

export const TTS_PROVIDER_FORMATS = {
  openai: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  azure: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  'volcengine-v1': ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
  'volcengine-v3': ['mp3', 'pcm', 'opus', 'ogg_opus'],
  minimax: ['mp3', 'pcm', 'flac', 'wav'],
};

/** provider 明确后补齐该 provider 的默认值；字段已有值时保留用户值。 */
const TTS_PROVIDER_DEFAULTS: Record<string, Record<string, unknown>> = {
  openai: { format: 'mp3' },
  azure: { format: 'mp3', apiVersion: '2024-02-15-preview' },
  'volcengine-v1': { format: 'mp3', sampleRate: 24000, cluster: 'volcano_tts' },
  'volcengine-v3': {
    format: 'mp3',
    sampleRate: 24000,
    defaultVoice: 'zh_female_xiaohe_uranus_bigtts',
    resourceId: 'seed-tts-2.0',
    authMode: 'new-console',
    protocol: 'http-chunked',
  },
  minimax: { format: 'mp3', sampleRate: 24000 },
};

/** 各 provider 的默认接口地址；azure 无默认，必须由用户填写资源域名。 */
export const TTS_PROVIDER_BASE_URLS: Record<string, string> = {
  openai: 'https://api.openai.com',
  azure: '',
  'volcengine-v1': 'https://openspeech.bytedance.com',
  'volcengine-v3': 'https://openspeech.bytedance.com',
  minimax: 'https://api.minimax.chat',
};

export const TTS_LEGACY_TYPE_CONFIG_KEYS = [
  'voices',
  'formats',
  'sampleRates',
  'strictVoices',
  'speaker',
];

export function ttsTypeConfigDefaults(source: Record<string, unknown>) {
  const provider = typeof source.provider === 'string' ? source.provider.trim().toLowerCase() : '';
  return Object.hasOwn(TTS_PROVIDER_DEFAULTS, provider)
    ? { ...TTS_PROVIDER_DEFAULTS[provider] }
    : {};
}
