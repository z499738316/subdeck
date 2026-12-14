import * as React from 'react';
import type { McpEndpointRef } from '@/components/mcp/types';
import type { McpServer } from '@/components/mcp/types';
import type { useResourcePageData } from '@/pages/resources/list/use-resource-page-data';
import type { ResourcePageParams } from '@/pages/resources/list/use-resources-page';
import type { CheckOutcome } from '@/components/mcp/check-model';
import { filterServers } from './server-model';
import type { EndpointDialogKind } from './server-dialogs';
import type { ServerCallbacks } from './server-cards';
import { useServerActions } from './use-server-actions';

type ResourcePageData = ReturnType<typeof useResourcePageData>;

export function toEndpoint(server: McpServer): McpEndpointRef {
  return { type: 'server', id: server.id, name: server.name };
}

/** 某条 mutation 是否正作用在这台服务器上（用于卡片按钮 pending）。 */
export function pendingFor(
  mutation: { isPending: boolean; variables?: { id: number } },
  server: McpServer,
): boolean {
  return mutation.isPending && mutation.variables?.id === server.id;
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

/**
 * MCP 服务器列表共享控制器（MCP 子视图与「全部」列表共用）：
 * 数据来自资源页同一份 mcpServers Query；搜索只过滤外部服务器，内置不受影响。
 */
export function useMcpResourcesController(params: ResourcePageParams, data: ResourcePageData) {
  const { builtin, external, total } = data.mcpParts;
  const serversQuery = data.mcp;
  const visible = filterServers(external, params.query);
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
    builtin,
    external,
    total,
    serversQuery,
    visible,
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

export type McpResourcesController = ReturnType<typeof useMcpResourcesController>;
