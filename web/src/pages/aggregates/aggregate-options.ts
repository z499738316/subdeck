import type { AggregateKind } from '@/pages/aggregates/aggregate-types';

export type AggregateFilter = 'all' | AggregateKind | 'mcp';

export const AGGREGATE_KINDS: AggregateKind[] = [
  'substore',
  'rules',
  'tvbox',
  'book_source',
  'file',
  'ai',
  'profile',
];

export const KIND_LABELS: Record<AggregateKind, string> = {
  substore: '代理订阅',
  rules: '规则',
  tvbox: 'TVBox',
  book_source: '书源',
  file: '文件',
  ai: 'AI 聚合',
  profile: '整包配置',
};

export const KIND_DESCRIPTIONS: Record<AggregateKind, string> = {
  substore: '把 Sub-Store 代理订阅组合成可直接分发的订阅链接。',
  rules: '把规则资源合并成 mihomo / sing-box / AdGuard 规则集。',
  tvbox: '合并 TVBox 多仓与单配置，输出统一配置。',
  book_source: '合并书源合集，按健康状态过滤后输出 Legado 订阅。',
  file: '把 OPML 或 raw 资源发布成一个公开文件。',
  ai: '一个地址接入多类 AI 模型，带密钥、故障转移与预算。',
  profile: '生成完整 mihomo / Nikki 配置，含订阅、规则集、策略组。',
};

/** 用户可见类型名：AI/文件/整包不再叠加「聚合」后缀。 */
export function aggregateTypeName(kind: AggregateKind): string {
  if (kind === 'ai') return 'AI 聚合';
  if (kind === 'file') return '文件聚合';
  if (kind === 'tvbox') return 'TVBox 聚合';
  if (kind === 'profile') return '整包配置';
  return `${KIND_LABELS[kind]}聚合`;
}

/** 文件聚合格式；与资源 kind 的映射见 fileResourceKind。 */
export const FILE_FORMATS = [
  { value: 'opml', label: 'OPML', description: '合并 OPML 订阅，输出 .xml' },
  { value: 'raw', label: 'raw', description: '拼接通用文本，输出 .txt' },
] as const;

export type FileFormat = (typeof FILE_FORMATS)[number]['value'];
export const FILE_FORMAT_VALUES: FileFormat[] = FILE_FORMATS.map((item) => item.value);
export const FILE_FORMAT_LABELS: Record<FileFormat, string> = { opml: 'OPML', raw: 'raw' };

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
