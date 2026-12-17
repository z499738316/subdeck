import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type {
  PluginDetail,
  PluginDetailResponse,
  PluginPackageRequest,
  PluginTestRequest,
  PluginTestResponse,
} from '@/lib/contracts/generated';
import { queryKeys } from '@/lib/query-keys';

export const BINDING_PAGE_SIZE = 50;

function applyDetail(queryClient: QueryClient, response: PluginDetailResponse): PluginDetail {
  const detail = response.data;
  queryClient.setQueryData(queryKeys.plugin(detail.id), response);
  void queryClient.invalidateQueries({ queryKey: queryKeys.pluginsList });
  return detail;
}

export function usePluginsList() {
  return useQuery({
    queryKey: queryKeys.pluginsList,
    queryFn: ({ signal }) => api.plugins(signal),
  });
}

export function usePlugin(id: string) {
  return useQuery({
    queryKey: queryKeys.plugin(id),
    queryFn: ({ signal }) => api.plugin(id, signal),
    enabled: Boolean(id),
  });
}

export function useOfficialPluginExample(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.pluginExample,
    queryFn: ({ signal }) => api.pluginOfficialExample(signal),
    enabled,
  });
}

export function useInstallPlugin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: PluginPackageRequest) => api.installPlugin(input),
    onSuccess: (response) => {
      applyDetail(queryClient, response);
    },
  });
}

export function useUpdatePlugin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: PluginPackageRequest }) =>
      api.updatePlugin(id, input),
    onSuccess: (response) => {
      applyDetail(queryClient, response);
    },
  });
}

export function useUpdatePluginBindings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, aggregateIds }: { id: string; aggregateIds: number[] }) =>
      api.updatePluginBindings(id, { aggregateIds }),
    onSuccess: (response) => {
      applyDetail(queryClient, response);
    },
  });
}

export function useEnablePlugin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.enablePlugin(id, { acknowledgeRisk: true }),
    onSuccess: (response) => {
      applyDetail(queryClient, response);
    },
  });
}

export function useDisablePlugin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.disablePlugin(id),
    onSuccess: (response) => {
      applyDetail(queryClient, response);
    },
  });
}

export function useUninstallPlugin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.uninstallPlugin(id),
    onSuccess: (_data, id) => {
      queryClient.removeQueries({ queryKey: queryKeys.plugin(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.pluginsList });
    },
  });
}

export function usePluginTest() {
  return useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: string;
      input: PluginTestRequest;
    }): Promise<PluginTestResponse> => api.testPlugin(id, input),
  });
}

export function useBindingAggregates(q: string, page: number, enabled = true) {
  const params = { kind: 'rules' as const, q, page, pageSize: BINDING_PAGE_SIZE };
  return useQuery({
    queryKey: queryKeys.aggregatesList(params),
    queryFn: ({ signal }) => api.aggregates(params, signal),
    enabled,
  });
}
