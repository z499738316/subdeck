import { useEffect, useMemo } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { readPageParam, withPageParam, withoutPageParam } from '@/hooks/use-page-param';
import { AI_TYPE_FILTER_VALUES, RESOURCE_VIEW_VALUES, type ResourceView } from './constants';
import {
  AI_ENABLED_FILTER_VALUES,
  filterFromPath,
  listQueryOf,
  type AiEnabledFilter,
  type AiTypeFilter,
  type FilterKey,
} from './resource-filters';

export const RESOURCE_PAGE_SIZE = 50;
export const SUBSCRIPTION_PAGE_SIZE = 50;

export interface ResourcePageParams {
  filter: FilterKey;
  query: string;
  setQuery: (value: string) => void;
  aiType: AiTypeFilter;
  setAiType: (value: AiTypeFilter) => void;
  /** AI 集群启用状态（`enabled=all|on|off`）；其他资源类型不使用。 */
  aiEnabled: AiEnabledFilter;
  setAiEnabled: (value: AiEnabledFilter) => void;
  view: ResourceView;
  setView: (value: ResourceView) => void;
  /** URL 页码（1 起始；page=1 省略，非法值 replace 清理）。 */
  page: number;
  setPage: (page: number) => void;
  replacePage: (page: number) => void;
}

type SetSearchParams = ReturnType<typeof useSearchParams>[1];

function readResourceParams(searchParams: URLSearchParams) {
  const query = searchParams.get('q') ?? '';
  const rawModel = searchParams.get('model');
  const rawEnabled = searchParams.get('enabled');
  const rawView = searchParams.get('view');

  const modelValid =
    rawModel !== null &&
    rawModel !== '' &&
    AI_TYPE_FILTER_VALUES.includes(rawModel as AiTypeFilter);
  const enabledValid =
    rawEnabled !== null &&
    rawEnabled !== '' &&
    AI_ENABLED_FILTER_VALUES.includes(rawEnabled as AiEnabledFilter);
  const viewValid =
    rawView !== null && rawView !== '' && RESOURCE_VIEW_VALUES.includes(rawView as ResourceView);
  const aiType: AiTypeFilter = modelValid ? (rawModel as AiTypeFilter) : 'all';
  const aiEnabled: AiEnabledFilter = enabledValid ? (rawEnabled as AiEnabledFilter) : 'all';
  const view: ResourceView = viewValid ? (rawView as ResourceView) : 'grid';
  const { page, canonical } = readPageParam(searchParams);

  const invalidKeys: string[] = [];
  if (!canonical) invalidKeys.push('page');
  if (rawModel !== null && rawModel !== '' && !modelValid) invalidKeys.push('model');
  if (rawEnabled !== null && rawEnabled !== '' && !enabledValid) invalidKeys.push('enabled');
  if (rawView !== null && rawView !== '' && !viewValid) invalidKeys.push('view');
  return { query, aiType, aiEnabled, view, page, canonical, normalizeKey: invalidKeys.join(',') };
}

function createFilterSetters(searchParams: URLSearchParams, setSearchParams: SetSearchParams) {
  const update = (mutate: (next: URLSearchParams) => void): void => {
    const next = new URLSearchParams(searchParams);
    mutate(next);
    next.delete('page');
    setSearchParams(next, { replace: true });
  };

  const setQuery = (value: string): void =>
    update((next) => {
      if (value) next.set('q', value);
      else next.delete('q');
    });

  const setAiType = (value: AiTypeFilter): void =>
    update((next) => {
      if (value === 'all') next.delete('model');
      else next.set('model', value);
    });

  const setAiEnabled = (value: AiEnabledFilter): void =>
    update((next) => {
      if (value === 'all') next.delete('enabled');
      else next.set('enabled', value);
    });

  const setView = (value: ResourceView): void =>
    update((next) => {
      if (value === 'grid') next.delete('view');
      else next.set('view', value);
    });

  return { setQuery, setAiType, setAiEnabled, setView };
}

function createPageSetters(
  searchParams: URLSearchParams,
  setSearchParams: SetSearchParams,
  canonical: boolean,
) {
  const setPage = (next: number): void => {
    const base = canonical ? searchParams : withoutPageParam(searchParams);
    setSearchParams(withPageParam(base, next), { replace: false });
  };

  const replacePage = (next: number): void => {
    setSearchParams(withPageParam(searchParams, next), { replace: true });
  };

  return { setPage, replacePage };
}

export function useResourcePageParams(): ResourcePageParams {
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const filter = filterFromPath(location.pathname);
  const { query, aiType, aiEnabled, view, page, canonical, normalizeKey } =
    readResourceParams(searchParams);

  useEffect(() => {
    if (!normalizeKey) return;
    const next = new URLSearchParams(searchParams);
    for (const key of normalizeKey.split(',')) next.delete(key);
    setSearchParams(next, { replace: true });
  }, [normalizeKey, searchParams, setSearchParams]);

  const { setQuery, setAiType, setAiEnabled, setView } = createFilterSetters(
    searchParams,
    setSearchParams,
  );
  const { setPage, replacePage } = createPageSetters(searchParams, setSearchParams, canonical);

  return {
    filter,
    query,
    setQuery,
    aiType,
    setAiType,
    aiEnabled,
    setAiEnabled,
    view,
    setView,
    page,
    setPage,
    replacePage,
  };
}

/** 资源列表查询参数：全部由服务端分页/筛选；订阅与 MCP 视图仅需资源全量统计。 */
export function resourceListParams(
  params: Pick<ResourcePageParams, 'filter' | 'query' | 'aiType' | 'aiEnabled' | 'page'>,
): Record<string, unknown> {
  if (params.filter === 'subscriptions' || params.filter === 'mcp') return { pageSize: 1 };
  const query: Record<string, unknown> = {
    page: params.page,
    pageSize: RESOURCE_PAGE_SIZE,
  };
  const base = listQueryOf(params.filter);
  if (base.kind) query.kind = base.kind;
  if (base.ruleType) query.ruleType = base.ruleType;
  if (params.filter === 'ai_model') {
    if (params.aiType !== 'all') query.model = params.aiType;
    if (params.aiEnabled !== 'all') query.enabled = params.aiEnabled;
  }
  const q = params.query.trim();
  if (q) query.q = q;
  return query;
}

/** 订阅体检查询参数：`/subscriptions` 走服务端分页/搜索；其它页面只取全量 summary。 */
export function subscriptionListParams(
  params: Pick<ResourcePageParams, 'filter' | 'query' | 'page'>,
): Record<string, unknown> {
  if (params.filter !== 'subscriptions') return { pageSize: 1 };
  const query: Record<string, unknown> = {
    page: params.page,
    pageSize: SUBSCRIPTION_PAGE_SIZE,
  };
  const q = params.query.trim();
  if (q) query.q = q;
  return query;
}

export function useResourcePageQueries(params: ResourcePageParams) {
  const resourceParams = useMemo(
    () => resourceListParams(params),
    [params.filter, params.query, params.page, params.aiType, params.aiEnabled],
  );
  const subscriptionParams = useMemo(
    () => subscriptionListParams(params),
    [params.filter, params.query, params.page],
  );
  const resources = useQuery({
    queryKey: queryKeys.resourceList(resourceParams),
    queryFn: ({ signal }) => api.resources(resourceParams, signal),
    staleTime: 60_000,
  });
  const subscriptions = useQuery({
    queryKey: queryKeys.subscriptionChecksList(subscriptionParams),
    queryFn: () => api.subscriptionChecks(subscriptionParams),
    retry: false,
    staleTime: 60_000,
  });
  const mcp = useQuery({
    queryKey: queryKeys.mcpServers,
    queryFn: ({ signal }) => api.mcpServers({}, signal),
    retry: false,
    staleTime: 60_000,
  });
  return { resources, subscriptions, mcp };
}
