import type { AggregateView, ResourceSummary } from './contracts/generated';

/** 通用 JSON 对象（表单草稿/预览请求体等非契约响应场景）。 */
export type JsonObject = Record<string, unknown>;

/** UI 选项联合：与生成类型同源，避免手写字段形状。 */
export type ResourceKind = ResourceSummary['kind'];
export type AggregateKind = AggregateView['kind'];
export type RuleType = 'proxy' | 'replace' | 'toc';
export type ResourceBehavior = 'classical' | 'domain' | 'ipcidr';
export type ResourceFormat = 'text' | 'yaml';
export type AiProtocol = 'openai' | 'anthropic';
export type AiAuthMode = 'auto' | 'none';
export type AiThinkingPolicy = 'auto' | 'always' | 'never';

export const RESOURCE_KINDS: ResourceKind[] = [
  'rules',
  'tvbox_json',
  'legado_book_source',
  'opml',
  'raw',
  'ai_model',
];
