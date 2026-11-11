/**
 * 资源类型主导航定义：资源区与 MCP 子视图共用，避免页面之间互相 import。
 * `to` 是路由地址；key 同时是计数键。
 */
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

/** 主筛选计数；`—` 表示该段数据未就绪。 */
export type FilterCounts = Partial<Record<ResourceFilterKey, number | string>>;
