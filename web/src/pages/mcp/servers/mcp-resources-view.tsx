import * as React from 'react';
import type { McpEndpointRef } from '@/components/mcp/types';
import type { McpServer } from '@/lib/api-types';
import type { useResourcePageData } from '@/pages/resources/list/use-resource-page-data';
import { ResourcesPageHeader } from '@/pages/resources/list/resources-page-header';
import { ResourcesPageToolbar } from '@/pages/resources/list/resources-page-toolbar';
import type { ResourcePageParams } from '@/pages/resources/list/use-resources-page';
import { filterServers } from './server-model';
import type { ServerCallbacks } from './server-cards';
import { ServerListSection } from './server-list';
import { McpServerEditorDialog } from './server-editor-dialog';
import { DeleteServerConfirm, EndpointDialogs, type EndpointDialogKind } from './server-dialogs';
import { useServerActions } from './use-server-actions';

type ResourcePageData = ReturnType<typeof useResourcePageData>;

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

function useMcpResourcesController(params: ResourcePageParams, data: ResourcePageData) {
  const { builtin, external, total } = data.mcpParts;
  const serversQuery = data.mcp;
  const visible = filterServers(external, params.query);
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<McpServer | null>(null);
  const [dialogKind, setDialogKind] = React.useState<EndpointDialogKind | null>(null);
  const [endpoint, setEndpoint] = React.useState<McpEndpointRef | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<McpServer | null>(null);
  const { checkMutation, updateMutation, deleteMutation } = useServerActions();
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
    actions,
  };
}

type McpResourcesController = ReturnType<typeof useMcpResourcesController>;

function McpResourcesDialogs({ controller }: { controller: McpResourcesController }) {
  const { editorOpen, setEditorOpen, editing, setEditing, deleteMutation, deleteTarget } =
    controller;
  return (
    <>
      <McpServerEditorDialog
        open={editorOpen}
        onOpenChange={(next) => {
          setEditorOpen(next);
          if (!next) setEditing(null);
        }}
        server={editing}
      />
      {controller.endpoint && controller.dialogKind ? (
        <EndpointDialogs
          endpoint={controller.endpoint}
          kind={controller.dialogKind}
          onClose={() => controller.setDialogKind(null)}
        />
      ) : null}
      <DeleteServerConfirm
        target={deleteTarget}
        pending={deleteMutation.isPending}
        onClose={() => controller.setDeleteTarget(null)}
        onConfirm={() =>
          runDelete(deleteMutation, deleteTarget, () => controller.setDeleteTarget(null))
        }
      />
    </>
  );
}

/**
 * `#/mcp` 的资源配置页内子视图：复用资源页页头、类型标签、工具栏与列表节奏，
 * 内容仍是既有 MCP 卡片与操作；不再是独立页面。
 */
export function McpResourcesView({
  params,
  data,
}: {
  params: ResourcePageParams;
  data: ResourcePageData;
}) {
  const controller = useMcpResourcesController(params, data);
  const { builtin, external, total, serversQuery, visible, actions } = controller;
  const ready = Boolean(serversQuery.data) && !serversQuery.isError;
  return (
    <div className="flex flex-col" data-testid="page-mcp">
      <div className="flex flex-col">
        <ResourcesPageHeader
          counts={data.counts}
          resultCount={0}
          mcp={{ total, external: external.length, ready }}
          onCreateMcp={() => controller.openEditor(null)}
        />
        <ResourcesPageToolbar
          filter={params.filter}
          query={params.query}
          onQueryChange={params.setQuery}
          aiType={params.aiType}
          onAiTypeChange={params.setAiType}
          counts={data.counts}
          aiCounts={data.aiCounts}
          view={params.view}
          onViewChange={params.setView}
          resultCount={0}
          loading={serversQuery.isPending}
          mcp={{
            total: serversQuery.isError ? 0 : total,
            filtered: visible.length,
            pending: serversQuery.isPending,
          }}
        />
      </div>
      <div className="mt-4 flex flex-col gap-3">
        <ServerListSection
          query={params.query}
          onQueryChange={params.setQuery}
          data={serversQuery.data}
          pending={serversQuery.isPending}
          error={serversQuery.isError ? serversQuery.error : null}
          builtin={builtin}
          visible={visible}
          actions={actions}
          checking={(server) => pendingFor(controller.checkMutation, server)}
          updating={(server) => pendingFor(controller.updateMutation, server)}
          onCreate={() => controller.openEditor(null)}
          onRetry={() => void serversQuery.refetch()}
        />
      </div>
      <McpResourcesDialogs controller={controller} />
    </div>
  );
}
