import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConsoleBand } from '@/components/common/console-band';
import { ResourceTypeNav } from '@/components/common/resource-type-nav';
import { SceneHeader } from '@/components/effects/scene-header';
import type { McpEndpointRef } from '@/components/mcp/types';
import type { McpServer } from '@/lib/api-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { useStringParam } from '@/hooks/use-url-state';
import type { ServerCallbacks } from './servers/server-cards';
import { ServerListSection, ServerListToolbar } from './servers/server-list';
import { McpServerEditorDialog } from './servers/server-editor-dialog';
import {
  DeleteServerConfirm,
  EndpointDialogs,
  type EndpointDialogKind,
} from './servers/server-dialogs';
import { filterServers } from './servers/server-model';
import { useServerActions } from './servers/use-server-actions';

function toEndpoint(server: McpServer): McpEndpointRef {
  return { type: 'server', id: server.id, name: server.name };
}

function pendingFor(
  mutation: { isPending: boolean; variables?: { id: number } },
  server: McpServer,
): boolean {
  return mutation.isPending && mutation.variables?.id === server.id;
}

function runDelete(
  mutation: { mutate: (server: McpServer) => void },
  target: McpServer | null,
  clear: () => void,
): void {
  if (target) mutation.mutate(target);
  clear();
}

function McpPageHeader({
  onCreate,
  total,
  external,
  pending,
}: {
  onCreate: () => void;
  total: number;
  external: number;
  pending: boolean;
}) {
  return (
    <SceneHeader
      variant="full"
      index="01"
      eyebrow="资源 / MCP"
      title="MCP 服务"
      description="维护 MCP 服务器、直连地址与访问 Token；内置 subdeck 端点固定置顶且只读。"
      back={{ to: '/', label: '返回资源' }}
      actions={
        <Button variant="primary" onClick={onCreate}>
          <Plus aria-hidden className="size-3.5" />
          新建 MCP
        </Button>
      }
      pill={pending ? undefined : `${total} 个 MCP · ${external} 个外部`}
    />
  );
}

function useMcpServerQuery(query: string) {
  const serversQuery = useQuery({
    queryKey: queryKeys.mcpServers,
    queryFn: ({ signal }) => api.mcpServers(signal),
  });
  const data = serversQuery.data;
  const items = data?.items ?? [];
  const builtin = data?.builtin ?? items.find((item) => item.builtin || item.id === 0);
  const external = items.filter((item) => item.id !== 0 && !item.builtin);
  const visible = filterServers(external, query);
  return { serversQuery, data, items, builtin, external, visible };
}

function useMcpPageController() {
  const [query, setQuery] = useStringParam('q', '', { replace: true });
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<McpServer | null>(null);
  const [dialogKind, setDialogKind] = React.useState<EndpointDialogKind | null>(null);
  const [endpoint, setEndpoint] = React.useState<McpEndpointRef | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<McpServer | null>(null);
  const { checkMutation, updateMutation, deleteMutation } = useServerActions();
  const { serversQuery, data, items, builtin, external, visible } = useMcpServerQuery(query);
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
    query,
    setQuery,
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
    serversQuery,
    data,
    items,
    builtin,
    visible,
    external,
    openEditor,
    actions,
  };
}

export default function McpPage() {
  const page = useMcpPageController();
  const { items, external, visible, data, builtin, serversQuery } = page;
  return (
    <div data-testid="page-mcp">
      <div className="flex flex-col">
        <McpPageHeader
          onCreate={() => page.openEditor(null)}
          total={items.length}
          external={external.length}
          pending={serversQuery.isPending}
        />
        <ConsoleBand className="mb-3">
          <ResourceTypeNav active="mcp" />
          <ServerListToolbar
            query={page.query}
            onQueryChange={page.setQuery}
            pending={serversQuery.isPending}
            total={items.length}
            filtered={visible.length}
          />
        </ConsoleBand>
      </div>
      <ServerListSection
        query={page.query}
        onQueryChange={page.setQuery}
        data={data}
        pending={serversQuery.isPending}
        error={serversQuery.isError ? serversQuery.error : null}
        builtin={builtin}
        visible={visible}
        total={items.length}
        actions={page.actions}
        checking={(server) => pendingFor(page.checkMutation, server)}
        updating={(server) => pendingFor(page.updateMutation, server)}
        onCreate={() => page.openEditor(null)}
        onRetry={() => void serversQuery.refetch()}
      />
      <McpServerEditorDialog
        open={page.editorOpen}
        onOpenChange={(next) => {
          page.setEditorOpen(next);
          if (!next) page.setEditing(null);
        }}
        server={page.editing}
      />
      {page.endpoint && page.dialogKind ? (
        <EndpointDialogs
          endpoint={page.endpoint}
          kind={page.dialogKind}
          onClose={() => page.setDialogKind(null)}
        />
      ) : null}
      <DeleteServerConfirm
        target={page.deleteTarget}
        pending={page.deleteMutation.isPending}
        onClose={() => page.setDeleteTarget(null)}
        onConfirm={() =>
          runDelete(page.deleteMutation, page.deleteTarget, () => page.setDeleteTarget(null))
        }
      />
    </div>
  );
}
