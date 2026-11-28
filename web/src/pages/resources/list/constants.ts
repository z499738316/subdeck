import type { RuleType } from '@/lib/api-types';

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

const RESOURCE_TEMPLATES: Record<string, string> = {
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
