import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { McpEndpointRef } from '@/components/mcp/types';
import type { McpServer } from '@/lib/api-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { useStringParam } from '@/hooks/use-url-state';
import type { ServerCallbacks } from './servers/server-cards';
import { ServerListSection } from './servers/server-list';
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

export default function McpPage() {
  const [query, setQuery] = useStringParam('q', '', { replace: true });
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<McpServer | null>(null);
  const [dialogKind, setDialogKind] = React.useState<EndpointDialogKind | null>(null);
  const [endpoint, setEndpoint] = React.useState<McpEndpointRef | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<McpServer | null>(null);
  const { checkMutation, updateMutation, deleteMutation } = useServerActions();
  const serversQuery = useQuery({
    queryKey: queryKeys.mcpServers,
    queryFn: ({ signal }) => api.mcpServers(signal),
  });
  const data = serversQuery.data;
  const items = data?.items ?? [];
  const builtin = data?.builtin ?? items.find((item) => item.builtin || item.id === 0);
  const external = items.filter((item) => item.id !== 0 && !item.builtin);
  const visible = filterServers(external, query);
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
  const checking = (server: McpServer) => pendingFor(checkMutation, server);
  const updating = (server: McpServer) => pendingFor(updateMutation, server);
  return (
    <div data-testid="page-mcp">
      <ServerListSection
        query={query}
        onQueryChange={setQuery}
        data={data}
        pending={serversQuery.isPending}
        error={serversQuery.isError ? serversQuery.error : null}
        builtin={builtin}
        visible={visible}
        total={items.length}
        actions={actions}
        checking={checking}
        updating={updating}
        onCreate={() => openEditor(null)}
        onRetry={() => void serversQuery.refetch()}
      />
      <McpServerEditorDialog
        open={editorOpen}
        onOpenChange={(next) => {
          setEditorOpen(next);
          if (!next) setEditing(null);
        }}
        server={editing}
      />
      {endpoint && dialogKind ? (
        <EndpointDialogs
          endpoint={endpoint}
          kind={dialogKind}
          onClose={() => setDialogKind(null)}
        />
      ) : null}
      <DeleteServerConfirm
        target={deleteTarget}
        pending={deleteMutation.isPending}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => runDelete(deleteMutation, deleteTarget, () => setDeleteTarget(null))}
      />
    </div>
  );
}
