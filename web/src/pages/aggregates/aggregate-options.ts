import type { AggregateKind } from '@/lib/api-types';

export type AggregateFilter = 'all' | AggregateKind | 'mcp';

export const AGGREGATE_KINDS: AggregateKind[] = [
  'substore',
  'rules',
  'tvbox',
  'book_source',
  'ai',
  'profile',
];

export const KIND_LABELS: Record<AggregateKind, string> = {
  substore: '代理订阅',
  rules: '规则',
  tvbox: 'TVBox',
  book_source: '书源',
  ai: 'AI 网关',
  profile: '整包配置',
};

export const KIND_DESCRIPTIONS: Record<AggregateKind, string> = {
  substore: '把 Sub-Store 代理订阅组合成可直接分发的订阅链接。',
  rules: '把规则资源合并成 mihomo / sing-box / AdGuard 规则集。',
  tvbox: '合并 TVBox 多仓与单配置，输出统一配置。',
  book_source: '合并书源合集，按健康状态过滤后输出 Legado 订阅。',
  ai: '把 AI 模型组合成带密钥、故障转移与预算的网关。',
  profile: '生成完整 mihomo / Nikki 配置，含订阅、规则集、策略组。',
};

export const RULE_TYPE_LABELS: Record<string, string> = {
  proxy: '代理规则',
  replace: '书源净化',
  toc: '书源目录',
};

export const BEHAVIOR_LABELS: Record<string, string> = {
  classical: 'classical',
  domain: 'domain',
  ipcidr: 'ipcidr',
};

export const AI_SCENES = [
  { value: 'chat', label: '对话网关', types: ['chat'] },
  { value: 'embedding', label: '向量网关', types: ['embedding'] },
  { value: 'rerank', label: '重排网关', types: ['rerank'] },
  { value: 'speech', label: '语音网关', types: ['tts', 'asr'] },
  { value: 'image', label: '图像网关', types: ['image'] },
  { value: 'video', label: '视频网关', types: ['video'] },
  { value: 'moderation', label: '审核网关', types: ['moderation'] },
];

export const AI_STRATEGIES = [
  { value: 'first', label: '首个生效', hint: '优先第 1 个模型，失败后按顺序切换。' },
  { value: 'weighted', label: '权重', hint: '按权重随机分配请求。' },
  { value: 'normal', label: '常规', hint: '按客户端请求的模型名精确匹配。' },
];

export const AGGREGATE_POLICIES = ['🚀 节点选择', '♻️ 自动选择', '🎯 全球直连', 'DIRECT', 'REJECT'];

export const PROFILE_SECTIONS = [
  { key: 'base', label: '基础', description: '名称、发布与密钥' },
  { key: 'subscriptions', label: '订阅', description: '代理订阅与间隔' },
  { key: 'rules', label: '规则集', description: '规则资源与聚合' },
  { key: 'groups', label: '策略组', description: '分组与成员' },
  { key: 'settings', label: '设置', description: 'mihomo 白名单字段' },
  { key: 'final', label: '终局', description: '最终规则' },
  { key: 'preview', label: '预览', description: '生成与下载' },
] as const;

export type ProfileSection = (typeof PROFILE_SECTIONS)[number]['key'];
export const PROFILE_SECTION_KEYS = PROFILE_SECTIONS.map((item) => item.key);
