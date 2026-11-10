import type { AiProtocol, ResourceKind, RuleType } from '@/lib/api-types';

/** 主筛选。key 同时是计数键；`to` 是路由地址。 */
export type ResourceFilterKey =
  | 'all'
  | 'rules'
  | 'tvbox_json'
  | 'legado_book_source'
  | 'opml'
  | 'ai_model'
  | 'subscriptions'
  | 'raw'
  | 'mcp';

export interface ResourceFilterDef {
  key: ResourceFilterKey;
  label: string;
  to: string;
}

export const RESOURCE_FILTERS: readonly ResourceFilterDef[] = [
  { key: 'all', label: '全部', to: '/' },
  { key: 'rules', label: '规则', to: '/rules' },
  { key: 'tvbox_json', label: 'TVBox', to: '/tvbox' },
  { key: 'legado_book_source', label: '书源', to: '/booksources' },
  { key: 'opml', label: '订阅清单', to: '/opml' },
  { key: 'ai_model', label: 'AI 模型', to: '/ai-models' },
  { key: 'subscriptions', label: '代理订阅', to: '/subscriptions' },
  { key: 'raw', label: '通用', to: '/generic' },
  { key: 'mcp', label: 'MCP', to: '/mcp' },
];

/** 规则子筛选：第一条是「全部规则」，不按 ruleType 过滤。 */
export interface RuleFilterDef {
  key: RuleType | '';
  label: string;
  to: string;
}

export const RULE_SUB_FILTERS: readonly RuleFilterDef[] = [
  { key: '', label: '全部规则', to: '/rules' },
  { key: 'proxy', label: '代理规则', to: '/rules/proxy' },
  { key: 'replace', label: '书源净化', to: '/rules/replace' },
  { key: 'toc', label: '书源目录', to: '/rules/toc' },
];

export const AI_MODEL_TYPES = [
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
] as const;

export type AiModelType = (typeof AI_MODEL_TYPES)[number];

/** AI 子筛选允许值，`all` 表示不按模型类型过滤。 */
export const AI_TYPE_FILTER_VALUES = ['all', ...AI_MODEL_TYPES] as const;

export type ResourceView = 'grid' | 'table';
export const RESOURCE_VIEW_VALUES = ['grid', 'table'] as const;

export const AI_MODEL_TYPE_LABELS: Record<string, { short: string; label: string }> = {
  chat: { short: '对话', label: '对话 / LLM' },
  embedding: { short: '向量', label: '向量 / Embedding' },
  rerank: { short: '重排', label: '重排 / Rerank' },
  tts: { short: '语音合成', label: '语音合成 / TTS' },
  asr: { short: '语音识别', label: '语音识别 / ASR' },
  image: { short: '图像', label: '图像生成' },
  video: { short: '视频', label: '视频生成' },
  moderation: { short: '审核', label: '内容审核' },
};

export const AI_TTS_PROVIDERS = [
  'openai',
  'azure',
  'volcengine-v1',
  'volcengine-v3',
  'minimax',
] as const;

export const AI_TTS_PROVIDER_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  azure: 'Azure OpenAI',
  'volcengine-v1': '火山引擎 v1',
  'volcengine-v3': '火山引擎 v3',
  minimax: 'MiniMax',
};

export const AI_CAPABILITY_LABELS: Record<string, string> = {
  text: '文本',
  vision: '视觉',
  audio_in: '音频输入',
  video_in: '视频输入',
  audio_out: '音频输出',
  image_out: '图像输出',
  video_out: '视频输出',
  tool_call: '工具调用',
  json: 'JSON',
  stream: '流式',
  reasoning: '推理',
  search: '搜索',
  voice_clone: '音色克隆',
};

export const AI_PRICING_MODE_LABELS: Record<string, string> = {
  usage: '按量计费',
  per_unit: '按单位计费',
  per_request: '按次计费',
  expression: '表达式计费',
};

export const AI_PROTOCOL_LABELS: Record<AiProtocol | string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
};

export interface AiEndpointPreset {
  type: string;
  path: string;
  method: string;
  short: string;
}

export const AI_MODEL_ENDPOINTS: Record<AiModelType, AiEndpointPreset> = {
  chat: { type: 'anthropic', path: '/v1/messages', method: 'POST', short: 'Anthropic' },
  embedding: {
    type: 'embeddings',
    path: '/v1/embeddings',
    method: 'POST',
    short: 'Embeddings',
  },
  rerank: { type: 'jina-rerank', path: '/v1/rerank', method: 'POST', short: 'Rerank' },
  tts: { type: 'audio-speech', path: '/v1/audio/speech', method: 'POST', short: 'Speech' },
  asr: {
    type: 'audio-transcription',
    path: '/v1/audio/transcriptions',
    method: 'POST',
    short: 'Transcriptions',
  },
  image: {
    type: 'image-generation',
    path: '/v1/images/generations',
    method: 'POST',
    short: 'Images',
  },
  video: { type: 'openai-video', path: '/v1/videos', method: 'POST', short: 'Video' },
  moderation: { type: 'moderation', path: '/v1/moderations', method: 'POST', short: 'Moderation' },
};

export const CHAT_ENDPOINT_OPTIONS: readonly { type: string; short: string }[] = [
  { type: 'anthropic', short: 'Anthropic Messages' },
  { type: 'openai', short: 'OpenAI Chat' },
  { type: 'openai-response', short: 'OpenAI Responses' },
  { type: 'openai-response-compact', short: 'OpenAI Responses Compact' },
];

export const KIND_CODES: Record<string, string> = {
  rules: 'RULE',
  tvbox_json: 'TVBOX',
  legado_book_source: 'BOOKSOURCE',
  opml: 'OPML',
  ai_model: 'AI',
  raw: 'RAW',
  subscriptions: 'SUB',
  mcp: 'MCP',
};

export const RESOURCE_KIND_TILES: readonly {
  kind: ResourceKind | 'subscription';
  label: string;
  description: string;
  icon: string;
}[] = [
  { kind: 'rules', label: '规则', description: '代理规则、书源净化与目录规则', icon: 'FileCode2' },
  { kind: 'tvbox_json', label: 'TVBox 源', description: 'TVBox 单仓或多仓 JSON', icon: 'Tv' },
  {
    kind: 'legado_book_source',
    label: '书源合集',
    description: 'Legado 书源 JSON 合集',
    icon: 'BookOpen',
  },
  { kind: 'opml', label: '订阅清单', description: 'OPML 订阅文件', icon: 'ListTree' },
  { kind: 'ai_model', label: 'AI 模型', description: '上游模型连接与网关聚合', icon: 'Sparkles' },
  {
    kind: 'subscription',
    label: '代理订阅',
    description: '在聚合配置中管理代理订阅',
    icon: 'Globe',
  },
  { kind: 'raw', label: '通用文件', description: '任意文本或配置文件', icon: 'FileText' },
];

export const RESOURCE_TEMPLATES: Record<string, string> = {
  'rules:proxy': `# mihomo / Clash 代理规则
# 每行一条规则，以 # 开头的是注释
# 示例：
# DOMAIN-SUFFIX,google.com,PROXY
# DOMAIN-KEYWORD,netflix,PROXY
# IP-CIDR,192.168.0.0/16,DIRECT,no-resolve
`,
  'rules:replace': `[
  {
    "id": 1,
    "name": "示例：去除本章完",
    "group": "示例",
    "pattern": "（本章完）",
    "replacement": "",
    "scope": "",
    "isEnabled": true,
    "isRegex": false,
    "timeoutMillisecond": 3000,
    "order": 0
  }
]
`,
  'rules:toc': `[
  {
    "id": 1,
    "name": "示例：匹配章节标题",
    "rule": "第\\\\S+章.*",
    "example": "第一章 开始",
    "serialNumber": 0,
    "enable": true
  }
]
`,
  opml: `{"version":1,"title":"我的订阅","feeds":[]}
`,
  tvbox_json: `{
  "sites": [
    {
      "key": "example",
      "name": "示例站点",
      "type": 3,
      "api": "https://example.com/api.php/provide/vod",
      "searchable": 1,
      "quickSearch": 1,
      "filterable": 1
    }
  ],
  "lives": [],
  "spider": "",
  "wallpaper": ""
}
`,
  legado_book_source: `[
  {
    "bookSourceName": "示例书源（请替换）",
    "bookSourceUrl": "https://www.example.com",
    "bookSourceType": 0,
    "bookSourceGroup": "示例",
    "bookSourceComment": "在编辑器中填写真实书源规则后再保存",
    "enabled": true,
    "enabledExplore": false,
    "searchUrl": "/search?q={{key}}",
    "ruleSearch": {
      "bookList": "",
      "name": "",
      "author": "",
      "bookUrl": ""
    },
    "ruleBookInfo": {
      "name": ""
    },
    "ruleToc": {
      "chapterList": "",
      "chapterName": "",
      "chapterUrl": ""
    },
    "ruleContent": {
      "content": ""
    }
  }
]
`,
  raw: '',
};

export function templateFor(kind: string, ruleType?: string): string {
  if (kind === 'rules') return RESOURCE_TEMPLATES[`rules:${ruleType || 'proxy'}`] || '';
  return RESOURCE_TEMPLATES[kind] || '';
}

export const AVAILABILITY_RANGES = ['24h', '7d', '30d'] as const;
export type AvailabilityRange = (typeof AVAILABILITY_RANGES)[number];

export const AVAILABILITY_RANGE_LABELS: Record<AvailabilityRange, string> = {
  '24h': '24 小时',
  '7d': '7 天',
  '30d': '30 天',
};
