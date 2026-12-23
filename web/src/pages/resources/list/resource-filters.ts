import type { ResourceSummary } from '@/lib/contracts/generated';
import type { RuleType } from '@/lib/types';
import { clusterHasType, clusterMatchesQuery, clusterTypeCounts } from '@/lib/ai-cluster';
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

/** 集群启用状态筛选（`enabled` URL 参数）；`all` 不按集群 enabled 过滤。 */
export const AI_ENABLED_FILTER_VALUES = ['all', 'on', 'off'] as const;
export type AiEnabledFilter = (typeof AI_ENABLED_FILTER_VALUES)[number];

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

export interface ResourceListFilterQuery {
  kind?: ResourceSummary['kind'];
  ruleType?: RuleType;
}

/** 路由筛选 → 服务端资源列表查询参数（kind/ruleType）；订阅/MCP 与「全部」不传 kind。 */
export function listQueryOf(filter: FilterKey): ResourceListFilterQuery {
  switch (filter) {
    case 'rules':
      return { kind: 'rules' };
    case 'rules:proxy':
      return { kind: 'rules', ruleType: 'proxy' };
    case 'rules:replace':
      return { kind: 'rules', ruleType: 'replace' };
    case 'rules:toc':
      return { kind: 'rules', ruleType: 'toc' };
    case 'tvbox_json':
    case 'legado_book_source':
    case 'opml':
    case 'ai_model':
    case 'raw':
      return { kind: filter };
    default:
      return {};
  }
}

function ruleTypeOf(filter: FilterKey): RuleType | '' {
  if (filter === 'rules:proxy') return 'proxy';
  if (filter === 'rules:replace') return 'replace';
  if (filter === 'rules:toc') return 'toc';
  return '';
}

export function matchesFilter(resource: ResourceSummary, filter: FilterKey): boolean {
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

export function searchResources(
  resources: readonly ResourceSummary[],
  query: string,
): ResourceSummary[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return [...resources];
  return resources.filter((resource) =>
    resource.kind === 'ai_model'
      ? // AI 集群额外匹配 baseUrl/上游模型名/全部对外名；非 AI 资源行为不变。
        clusterMatchesQuery(resource, keyword)
      : resource.name.toLowerCase().includes(keyword) ||
        resource.slug.toLowerCase().includes(keyword) ||
        (resource.description || '').toLowerCase().includes(keyword),
  );
}

export interface ApplyFilterInput {
  filter: FilterKey;
  query: string;
  aiType: AiTypeFilter;
  /** 可选：AI 集群启用状态；缺省视为 all（保持既有调用兼容）。 */
  aiEnabled?: AiEnabledFilter;
}

function matchesAiFilters(resource: ResourceSummary, input: ApplyFilterInput): boolean {
  if (input.aiType !== 'all' && !clusterHasType(resource.ai, input.aiType)) return false;
  if (input.aiEnabled && input.aiEnabled !== 'all') {
    return Boolean(resource.enabled) === (input.aiEnabled === 'on');
  }
  return true;
}

export function applyFilters(
  resources: readonly ResourceSummary[],
  input: ApplyFilterInput,
): ResourceSummary[] {
  const filtered = resources.filter((resource) => {
    if (!matchesFilter(resource, input.filter)) return false;
    if (input.filter === 'ai_model' && !matchesAiFilters(resource, input)) return false;
    return true;
  });
  return searchResources(filtered, input.query);
}

/** 计数只看资源集合；订阅/MCP 计数由页面用各自 Query 覆盖。 */
export function countResources(resources: readonly ResourceSummary[], filter: FilterKey): number {
  if (filter === 'all') return resources.length;
  return resources.filter((resource) => matchesFilter(resource, filter)).length;
}

/** 类型 chips 计数：按集群内「存在」的有效类型计数（同一集群可计入多个类型），all=集群数。 */
export function aiTypeCounts(resources: readonly ResourceSummary[]): Record<AiTypeFilter, number> {
  const counts: Record<string, number> = { all: 0 };
  for (const type of AI_MODEL_TYPES) counts[type] = 0;
  for (const resource of resources) {
    if (resource.kind !== 'ai_model') continue;
    counts.all += 1;
    for (const item of clusterTypeCounts(resource.ai)) counts[item.type] += 1;
  }
  return counts as Record<AiTypeFilter, number>;
}

export function searchPlaceholder(filter: FilterKey): string {
  const main = mainFilterOf(filter);
  if (main === 'rules') return '搜索规则名称、标识或描述';
  if (main === 'ai_model') return '搜索集群名称、接口地址、上游模型或对外名';
  if (main === 'tvbox_json') return '搜索 TVBox 源名称、标识或描述';
  if (main === 'legado_book_source') return '搜索书源名称、标识或描述';
  if (main === 'opml') return '搜索 OPML 名称、标识或描述';
  if (main === 'raw') return '搜索通用资源名称、标识或描述';
  return '搜索名称、标识或描述';
}

export function hasActiveFilter(filter: FilterKey, query: string, aiType: AiTypeFilter): boolean {
  return filter !== 'all' || query.trim().length > 0 || aiType !== 'all';
}

/**
 * 缩窄态判定（裁决二）：搜索词非空，或任一子筛选生效（规则子类型 / AI 模型类型 /
 * AI 启用状态）。只选中某个主 tab 不算——此时 tab 计数与结果数本就相等。
 * 缩窄态下带计数的 tab 计数弱化、工具栏结果数改「匹配 N 个结果」；非缩窄态外观完全不变。
 */
export function isNarrowedFilterState(input: {
  query: string;
  filter: FilterKey;
  aiType: AiTypeFilter;
  aiEnabled: AiEnabledFilter;
}): boolean {
  if (input.query.trim().length > 0) return true;
  if (
    input.filter === 'rules:proxy' ||
    input.filter === 'rules:replace' ||
    input.filter === 'rules:toc'
  ) {
    return true;
  }
  if (input.aiType !== 'all') return true;
  return input.aiEnabled !== 'all';
}
