import { usePageParam } from '@/hooks/use-page-param';
import type { McpServer } from '@/components/mcp/types';
import type { useResourcePageData } from '@/pages/resources/list/use-resource-page-data';
import type { ResourcePageParams } from '@/pages/resources/list/use-resources-page';
import { filterServers } from './server-model';
import {
  useMcpPageEffects,
  useMcpPageQuery,
  useMcpResourcesActionsState,
  useMcpSearchSetter,
} from './use-mcp-resources-state';

export { toEndpoint } from './use-mcp-resources-state';

type ResourcePageData = ReturnType<typeof useResourcePageData>;

/** 某条 mutation 是否正作用在这台服务器上（用于卡片按钮 pending）。 */
export function pendingFor(
  mutation: { isPending: boolean; variables?: { id: number } },
  server: McpServer,
): boolean {
  return mutation.isPending && mutation.variables?.id === server.id;
}

/**
 * MCP 服务器列表控制器：MCP 子视图自持服务端查询（外部服务服务端分页/搜索，
 * 内置固定首位）；资源页「全部」仍传 data 复用既有 mcp 查询，保持接口兼容。
 */
export function useMcpResourcesController(params: ResourcePageParams, data?: ResourcePageData) {
  const legacy = data;
  const { page, setPage, replacePage } = usePageParam();
  const query = useMcpPageQuery(params, legacy, page);
  useMcpPageEffects({
    legacy: Boolean(legacy),
    query: params.query,
    page,
    replacePage,
    isSuccess: query.serversQuery.isSuccess,
    total: query.pagination?.total,
    totalPages: query.pagination?.totalPages,
  });
  const setQuery = useMcpSearchSetter();
  const visible = legacy ? filterServers(query.external, params.query) : query.external;
  const state = useMcpResourcesActionsState();
  return {
    legacy: Boolean(legacy),
    builtin: query.builtin,
    external: query.external,
    total: query.total,
    serverCount: query.serverCount,
    builtinCount: query.builtinCount,
    matchedTotal: query.matchedTotal,
    stats: query.stats,
    pagination: query.pagination,
    outOfRange: query.outOfRange,
    page,
    setPage,
    setQuery,
    serversQuery: query.serversQuery,
    visible,
    editorOpen: state.editorOpen,
    setEditorOpen: state.setEditorOpen,
    editing: state.editing,
    setEditing: state.setEditing,
    dialogKind: state.dialogKind,
    setDialogKind: state.setDialogKind,
    endpoint: state.endpoint,
    deleteTarget: state.deleteTarget,
    setDeleteTarget: state.setDeleteTarget,
    checkMutation: state.checkMutation,
    updateMutation: state.updateMutation,
    deleteMutation: state.deleteMutation,
    openEditor: state.openEditor,
    feedback: state.feedback,
    dismissFeedback: state.dismissFeedback,
    actions: state.actions,
  };
}

export type McpResourcesController = ReturnType<typeof useMcpResourcesController>;
