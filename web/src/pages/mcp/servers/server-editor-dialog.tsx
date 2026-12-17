import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { McpServer } from '@/components/mcp/types';
import { ServerEditorBody } from './server-editor-fields';
import { useServerEditor } from './use-server-editor';

export function ServerEditorConfirmations({
  editor,
  server,
}: {
  editor: ReturnType<typeof useServerEditor>;
  server: McpServer | null;
}) {
  const clearLabel = editor.clearTarget?.field === 'headers' ? '请求头' : '环境变量';
  return (
    <>
      <ConfirmDialog
        open={Boolean(editor.clearTarget)}
        onOpenChange={(next) => !next && editor.setClearTarget(null)}
        title={`清除已保存的${clearLabel}？`}
        description={`「${editor.clearTarget?.key ?? ''}」的值将被删除，保存 MCP 后生效；此操作不可恢复。`}
        tone="danger"
        confirmLabel="清除"
        requireCheckbox={`我了解将删除该${clearLabel}值`}
        onConfirm={editor.confirmClear}
      />
      <ConfirmDialog
        open={editor.slugConfirmOpen}
        onOpenChange={editor.setSlugConfirmOpen}
        title="修改公开 slug？"
        description={`旧地址 /mcp/s/${server?.slug ?? ''} 会立即失效并返回 404，需要重新分发客户端配置。`}
        tone="danger"
        confirmLabel="确认修改"
        requireCheckbox="我了解旧公开地址会失效"
        onConfirm={() => editor.submit(true)}
      />
      <ConfirmDialog
        open={editor.discardOpen}
        onOpenChange={editor.setDiscardOpen}
        title="放弃未保存的修改？"
        description="关闭后本次编辑内容会丢失。"
        tone="danger"
        confirmLabel="放弃并关闭"
        onConfirm={editor.discard}
      />
    </>
  );
}

export function McpServerEditorDialog({
  open,
  onOpenChange,
  server,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  server: McpServer | null;
}) {
  const editor = useServerEditor(open, server, onOpenChange);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : editor.requestClose())}
    >
      <DialogContent size="lg" className="max-w-[640px]" data-testid="dialog-mcp-editor">
        <DialogHeader>
          <DialogTitle>{server ? `编辑 MCP · ${server.name}` : '新建 MCP 服务'}</DialogTitle>
          <DialogDescription>
            env/headers 加密保存且不回显；留空表示保持原值，填写才替换。slug 修改会改变公开路径。
          </DialogDescription>
        </DialogHeader>
        <ServerEditorBody
          form={editor.form}
          errors={editor.errors}
          actionError={editor.actionError}
          editing={Boolean(server)}
          initialTransport={server?.transport}
          onPatch={editor.patch}
          onNameInput={editor.nameInput}
          onSlugInput={editor.onSlugInput}
          onPairRows={editor.pairRows}
          onRequestReplace={editor.replacePair}
          onRequestClear={(field, key) => editor.setClearTarget({ field, key })}
        />
        <DialogFooter>
          <Button variant="secondary" onClick={editor.requestClose}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={editor.save.isPending}
            onClick={() => editor.submit(false)}
          >
            {server ? '保存修改' : '创建 MCP'}
          </Button>
        </DialogFooter>
      </DialogContent>
      <ServerEditorConfirmations editor={editor} server={server} />
    </Dialog>
  );
}
