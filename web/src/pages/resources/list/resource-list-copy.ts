import type { ResourceSummary } from '@/lib/contracts/generated';
import type { FilterKey } from './resource-filters';

export const CREATE_LABELS: Record<FilterKey, string> = {
  all: '新建',
  rules: '新建规则',
  'rules:proxy': '新建规则',
  'rules:replace': '新建规则',
  'rules:toc': '新建规则',
  tvbox_json: '新建 TVBox',
  legado_book_source: '新建书源',
  opml: '新建 OPML',
  ai_model: '新建 AI 模型',
  subscriptions: '新建代理订阅',
  raw: '新建通用',
  mcp: '新建 MCP 服务',
};

export const LIST_TITLES: Record<FilterKey, string> = {
  all: '资源',
  rules: '规则',
  'rules:proxy': '代理规则',
  'rules:replace': '书源净化',
  'rules:toc': '书源目录',
  tvbox_json: 'TVBox',
  legado_book_source: '书源',
  opml: 'OPML',
  ai_model: 'AI 模型',
  subscriptions: '代理订阅',
  raw: '通用',
  mcp: 'MCP 服务',
};

/** 规则子筛选预选创建内子类型（仍可在表单调整）。 */
export function ruleTypeOfFilter(filter: FilterKey): 'proxy' | 'replace' | 'toc' | undefined {
  if (filter === 'rules:proxy') return 'proxy';
  if (filter === 'rules:replace') return 'replace';
  if (filter === 'rules:toc') return 'toc';
  return undefined;
}

/** 类型页固定 kind：规则子筛选统一按规则创建；其余类型与筛选 key 同名。 */
export function createKindOf(filter: FilterKey): ResourceSummary['kind'] {
  if (filter.startsWith('rules')) return 'rules';
  if (
    filter === 'tvbox_json' ||
    filter === 'legado_book_source' ||
    filter === 'opml' ||
    filter === 'raw'
  ) {
    return filter;
  }
  return 'raw';
}
