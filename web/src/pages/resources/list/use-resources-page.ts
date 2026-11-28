import { useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { useResources } from '@/hooks/use-data';
import { useEnumParam, useStringParam } from '@/hooks/use-url-state';
import { AI_TYPE_FILTER_VALUES, RESOURCE_VIEW_VALUES, type ResourceView } from './constants';
import {
  AI_ENABLED_FILTER_VALUES,
  filterFromPath,
  type AiEnabledFilter,
  type AiTypeFilter,
  type FilterKey,
} from './resource-filters';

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
}

export function useResourcePageParams(): ResourcePageParams {
  const location = useLocation();
  const filter = filterFromPath(location.pathname);
  const [query, setQuery] = useStringParam('q', '', { replace: true });
  const [aiType, setAiType] = useEnumParam<AiTypeFilter>('model', AI_TYPE_FILTER_VALUES, 'all', {
    replace: true,
  });
  const [aiEnabled, setAiEnabled] = useEnumParam<AiEnabledFilter>(
    'enabled',
    AI_ENABLED_FILTER_VALUES,
    'all',
    { replace: true },
  );
  const [view, setView] = useEnumParam<ResourceView>('view', RESOURCE_VIEW_VALUES, 'grid', {
    replace: true,
  });
  return { filter, query, setQuery, aiType, setAiType, aiEnabled, setAiEnabled, view, setView };
}

export function useResourcePageQueries() {
  const resources = useResources();
  const subscriptions = useQuery({
    queryKey: queryKeys.subscriptionChecks,
    queryFn: () => api.subscriptionChecks(),
    retry: false,
    staleTime: 60_000,
  });
  const mcp = useQuery({
    queryKey: queryKeys.mcpServers,
    queryFn: ({ signal }) => api.mcpServers(signal),
    retry: false,
    staleTime: 60_000,
  });
  return { resources, subscriptions, mcp };
}
