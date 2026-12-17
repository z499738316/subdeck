import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import type { McpEndpointRef, McpServer } from '@/components/mcp/types';
import type { useResourcePageData } from '@/pages/resources/list/use-resource-page-data';
import type { ResourcePageParams } from '@/pages/resources/list/use-resources-page';
import type { CheckOutcome } from '@/components/mcp/check-model';
import { mcpServerParts } from './server-model';
import type { EndpointDialogKind } from './server-dialogs';
import type { ServerCallbacks } from './server-cards';
import { useServerActions } from './use-server-actions';

type ResourcePageData = ReturnType<typeof useResourcePageData>;

const MCP_PAGE_SIZE = 50;

export function toEndpoint(server: McpServer): McpEndpointRef {
  return { type: 'server', id: server.id, name: server.name };
}

function useCheckFeedback() {
  const [feedback, setFeedback] = React.useState<Record<number, CheckOutcome>>({});
  const dismissFeedback = (serverId: number) =>
    setFeedback((prev) => {
      if (!(serverId in prev)) return prev;
      const next = { ...prev };
      delete next[serverId];
      return next;
    });
  return { feedback, setFeedback, dismissFeedback };
}

function useMcpQueryParams(query: string, page: number) {
  const trimmed = query.trim();
  return React.useMemo(
    () => ({
      page,
      pageSize: MCP_PAGE_SIZE,
      ...(trimmed ? { q: trimmed } : {}),
    }),
    [page, trimmed],
  );
}

export function useMcpPageQuery(
  params: ResourcePageParams,
  legacy: ResourcePageData | undefined,
  page: number,
) {
  const queryParams = useMcpQueryParams(params.query, page);
  const selfQuery = useQuery({
    queryKey: queryKeys.mcpServersList(queryParams),
    queryFn: ({ signal }) => api.mcpServers(queryParams, signal),
    enabled: !legacy,
  });
  const serversQuery = legacy ? legacy.mcp : selfQuery;
  const legacyParts = React.useMemo(() => mcpServerParts(legacy?.mcp.data), [legacy?.mcp.data]);
  const meta = serversQuery.data?.meta;
  const builtin = legacy ? legacyParts.builtin : (meta?.builtin as McpServer | undefined);
  const external = React.useMemo(() => {
    if (legacy) return legacyParts.external;
    return ((serversQuery.data?.data ?? []) as McpServer[]).filter((item) => item.id !== 0);
  }, [legacy, legacyParts.external, serversQuery.data]);
  const pagination = legacy ? undefined : serversQuery.data?.pagination;
  const outOfRange = Boolean(pagination && pagination.total > 0 && page > pagination.totalPages);
  const serverCount = meta?.serverCount ?? (legacy ? legacyParts.external.length : external.length);
  const builtinCount = meta?.builtinCount ?? (builtin ? 1 : 0);
  return {
    queryParams,
    serversQuery,
    legacyParts,
    builtin,
    external,
    pagination,
    outOfRange,
    serverCount,
    builtinCount,
    total: serverCount + builtinCount,
    matchedTotal: pagination?.total ?? null,
    stats: meta?.stats,
  };
}

export function useMcpPageEffects(options: {
  legacy: boolean;
  query: string;
  page: number;
  replacePage: (page: number) => void;
  isSuccess: boolean;
  total?: number;
  totalPages?: number;
}) {
  const { legacy, query, page, replacePage, isSuccess, total, totalPages } = options;
  const previousQuery = React.useRef(query);
  React.useEffect(() => {
    if (previousQuery.current === query) return;
    previousQuery.current = query;
    if (page > 1) replacePage(1);
  }, [query, page, replacePage]);
  React.useEffect(() => {
    if (legacy || !isSuccess || total === undefined || totalPages === undefined) return;
    if (total === 0) {
      if (page !== 1) replacePage(1);
      return;
    }
    if (page > totalPages) replacePage(totalPages);
  }, [legacy, isSuccess, total, totalPages, page, replacePage]);
}

export function useMcpSearchSetter() {
  const [searchParams, setSearchParams] = useSearchParams();
  return React.useCallback(
    (value: string) => {
      const next = new URLSearchParams(searchParams);
      if (value) next.set('q', value);
      else next.delete('q');
      next.delete('page');
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );
}

export function useMcpResourcesActionsState() {
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<McpServer | null>(null);
  const [dialogKind, setDialogKind] = React.useState<EndpointDialogKind | null>(null);
  const [endpoint, setEndpoint] = React.useState<McpEndpointRef | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<McpServer | null>(null);
  const { feedback, setFeedback, dismissFeedback } = useCheckFeedback();
  const { checkMutation, updateMutation, deleteMutation } = useServerActions({
    onCheckSuccess: (server, outcome) => setFeedback((prev) => ({ ...prev, [server.id]: outcome })),
  });
  const openEditor = (server: McpServer | null) => {
    setEditing(server);
    setEditorOpen(true);
  };
  const openEndpoint = (kind: EndpointDialogKind, server: McpServer) => {
    setEndpoint(toEndpoint(server));
    setDialogKind(kind);
  };
  const actions: ServerCallbacks = {
    onEdit: openEditor,
    onDelete: setDeleteTarget,
    onCheck: (server) => checkMutation.mutate(server),
    onToggleEnabled: (server, enabled) =>
      updateMutation.mutate({ id: server.id, input: { enabled } }),
    onToggleDirect: (server, enabled) =>
      updateMutation.mutate({ id: server.id, input: { directEnabled: enabled } }),
    onTools: (server) => openEndpoint('tools', server),
    onTokens: (server) => openEndpoint('tokens', server),
    onExport: (server) => openEndpoint('export', server),
  };
  return {
    editorOpen,
    setEditorOpen,
    editing,
    setEditing,
    dialogKind,
    setDialogKind,
    endpoint,
    deleteTarget,
    setDeleteTarget,
    checkMutation,
    updateMutation,
    deleteMutation,
    openEditor,
    feedback,
    dismissFeedback,
    actions,
  };
}
