import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { SubscriptionEditorState } from './use-subscription-editor';

/** 放弃未保存修改确认框；页面与 Sheet 共用。 */
export function SubscriptionEditorDialogs({
  editor,
  onOpenChange,
}: {
  editor: SubscriptionEditorState;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <ConfirmDialog
      open={editor.closeOpen}
      onOpenChange={editor.setCloseOpen}
      title="放弃未保存的修改？"
      description="关闭后当前订阅修改会丢失。"
      tone="danger"
      confirmLabel="放弃修改"
      onConfirm={() => {
        editor.setCloseOpen(false);
        editor.state.setDirty(false);
        onOpenChange(false);
      }}
    />
  );
}
