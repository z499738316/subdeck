import type { Resource, RuleType } from '@/lib/api-types';
import type { ResourceFilterKey } from '@/lib/resource-type-filters';
import { AI_MODEL_TYPES, type AiModelType } from './constants';

export type FilterKey =
  | 'all'
  | 'rules'
  | 'rules:proxy'
  | 'rules:replace'
  | 'rules:toc'
  | 'tvbox_json'
  | 'legado_book_source'
  | 'opml'
  | 'ai_model'
  | 'subscriptions'
  | 'raw'
  | 'mcp';

export type AiTypeFilter = 'all' | AiModelType;

const PATH_FILTERS: Record<string, FilterKey> = {
  '/': 'all',
  '/rules': 'rules',
  '/rules/proxy': 'rules:proxy',
  '/rules/replace': 'rules:replace',
  '/rules/toc': 'rules:toc',
  '/tvbox': 'tvbox_json',
  '/booksources': 'legado_book_source',
  '/opml': 'opml',
  '/ai-models': 'ai_model',
  '/subscriptions': 'subscriptions',
  '/generic': 'raw',
  '/mcp': 'mcp',
};

export function filterFromPath(pathname: string): FilterKey {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return PATH_FILTERS[normalized] || 'all';
}

/** 主筛选键：规则子筛选归到 rules。 */
export function mainFilterOf(filter: FilterKey): ResourceFilterKey {
  if (filter === 'rules:proxy' || filter === 'rules:replace' || filter === 'rules:toc') {
    return 'rules';
  }
  return filter;
}

export function ruleTypeOf(filter: FilterKey): RuleType | '' {
  if (filter === 'rules:proxy') return 'proxy';
  if (filter === 'rules:replace') return 'replace';
  if (filter === 'rules:toc') return 'toc';
  return '';
}

export function matchesFilter(resource: Resource, filter: FilterKey): boolean {
  const ruleType = ruleTypeOf(filter);
  if (ruleType) return resource.kind === 'rules' && resource.ruleType === ruleType;
  if (filter === 'all') return true;
  if (filter === 'rules') return resource.kind === 'rules';
  return (resource.kind as string) === filter;
}

export function normalizeAiType(value: unknown): AiModelType {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  return AI_MODEL_TYPES.includes(raw as AiModelType) ? (raw as AiModelType) : 'chat';
}

export function searchResources(resources: readonly Resource[], query: string): Resource[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return [...resources];
  return resources.filter(
    (resource) =>
      resource.name.toLowerCase().includes(keyword) ||
      resource.slug.toLowerCase().includes(keyword) ||
      (resource.description || '').toLowerCase().includes(keyword),
  );
}

export interface ApplyFilterInput {
  filter: FilterKey;
  query: string;
  aiType: AiTypeFilter;
}

export function applyFilters(resources: readonly Resource[], input: ApplyFilterInput): Resource[] {
  const filtered = resources.filter((resource) => {
    if (!matchesFilter(resource, input.filter)) return false;
    if (
      input.filter === 'ai_model' &&
      input.aiType !== 'all' &&
      normalizeAiType(resource.ai?.modelType) !== input.aiType
    ) {
      return false;
    }
    return true;
  });
  return searchResources(filtered, input.query);
}

/** 计数只看资源集合；订阅/MCP 计数由页面用各自 Query 覆盖。 */
export function countResources(resources: readonly Resource[], filter: FilterKey): number {
  if (filter === 'all') return resources.length;
  return resources.filter((resource) => matchesFilter(resource, filter)).length;
}

export function aiTypeCounts(resources: readonly Resource[]): Record<AiTypeFilter, number> {
  const counts: Record<string, number> = { all: 0 };
  for (const type of AI_MODEL_TYPES) counts[type] = 0;
  for (const resource of resources) {
    if (resource.kind !== 'ai_model') continue;
    counts.all += 1;
    counts[normalizeAiType(resource.ai?.modelType)] += 1;
  }
  return counts as Record<AiTypeFilter, number>;
}

export function searchPlaceholder(filter: FilterKey): string {
  const main = mainFilterOf(filter);
  if (main === 'rules') return '搜索规则名称、标识或描述';
  if (main === 'ai_model') return '搜索模型名称、标识或描述';
  if (main === 'tvbox_json') return '搜索 TVBox 源名称、标识或描述';
  if (main === 'legado_book_source') return '搜索书源名称、标识或描述';
  if (main === 'opml') return '搜索订阅清单名称、标识或描述';
  if (main === 'raw') return '搜索通用资源名称、标识或描述';
  return '搜索名称、标识或描述';
}

export function hasActiveFilter(filter: FilterKey, query: string, aiType: AiTypeFilter): boolean {
  return filter !== 'all' || query.trim().length > 0 || aiType !== 'all';
}
