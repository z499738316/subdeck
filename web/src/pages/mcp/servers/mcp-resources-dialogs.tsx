import type { McpServer } from '@/components/mcp/types';
import { McpServerEditorDialog } from './server-editor-dialog';
import { DeleteServerConfirm, EndpointDialogs } from './server-dialogs';
import type { McpResourcesController } from './use-mcp-resources-controller';

function runDelete(
  mutation: { mutate: (server: McpServer) => void },
  target: McpServer | null,
  clear: () => void,
): void {
  if (target) mutation.mutate(target);
  clear();
}

/** MCP 编辑/端点（工具、Token、导出）/删除弹窗；列表壳与「全部」列表共用。 */
export function McpResourcesDialogs({ controller }: { controller: McpResourcesController }) {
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
