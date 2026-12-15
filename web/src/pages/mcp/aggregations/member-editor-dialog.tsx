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
import type { AggregationMember } from './aggregation-model';
import { MemberEditorBody } from './member-editor-fields';
import { useMemberEditor } from './use-member-editor';

type Editor = ReturnType<typeof useMemberEditor>;

export function MemberEditorConfirmations({
  editor,
  member,
}: {
  editor: Editor;
  member: AggregationMember | null;
}) {
  const clearLabel = editor.clearTarget?.field === 'headers' ? '请求头' : '环境变量';
  return (
    <>
      <ConfirmDialog
        open={Boolean(editor.clearTarget)}
        onOpenChange={(next) => !next && editor.setClearTarget(null)}
        title={`清除已保存的${clearLabel}？`}
        description={`「${editor.clearTarget?.key ?? ''}」的值将被删除，保存成员后生效；此操作不可恢复。`}
        tone="danger"
        confirmLabel="清除"
        requireCheckbox={`我了解将删除该${clearLabel}值`}
        onConfirm={editor.confirmClear}
      />
      <ConfirmDialog
        open={editor.slugConfirmOpen}
        onOpenChange={editor.setSlugConfirmOpen}
        title="修改成员 slug？"
        description={`旧工具名前缀「${member?.slug ?? ''}__」会立即失效，聚合工具开关需要重新确认；客户端需要更新配置。`}
        tone="danger"
        confirmLabel="确认修改"
        requireCheckbox="我了解旧工具名前缀会失效"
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

export function McpMemberEditorDialog({
  open,
  onOpenChange,
  aggregationId,
  member,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aggregationId: number;
  member: AggregationMember | null;
}) {
  const editor = useMemberEditor(open, aggregationId, member, onOpenChange);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : editor.requestClose())}
    >
      <DialogContent size="lg" data-testid="dialog-mcp-member-editor">
        <DialogHeader>
          <DialogTitle>{member ? `编辑成员 · ${member.name}` : '添加 MCP 成员'}</DialogTitle>
          <DialogDescription>
            只支持在聚合内内联新建；成员独立启用，工具名固定为
            <span className="font-mono"> &lt;成员slug&gt;__&lt;工具名&gt;</span>。
          </DialogDescription>
        </DialogHeader>
        <MemberEditorBody
          form={editor.form}
          errors={editor.errors}
          actionError={editor.actionError}
          editing={Boolean(member)}
          initialTransport={member?.transport}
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
            {member ? '保存成员' : '添加成员'}
          </Button>
        </DialogFooter>
      </DialogContent>
      <MemberEditorConfirmations editor={editor} member={member} />
    </Dialog>
  );
}
