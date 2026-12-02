import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { SubscriptionEditorState } from './use-subscription-editor';

/** 一次性链接未复制、放弃未保存修改两个确认框；页面与 Sheet 共用。 */
export function SubscriptionEditorDialogs({
  editor,
  onOpenChange,
}: {
  editor: SubscriptionEditorState;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <>
      <ConfirmDialog
        open={editor.oneTimeCloseOpen}
        onOpenChange={editor.setOneTimeCloseOpen}
        title="尚未复制，确定关闭？"
        description="关闭后该值会从内存清除，无法再次查看。"
        tone="danger"
        confirmLabel="仍然关闭"
        onConfirm={() => {
          editor.setOneTimeCloseOpen(false);
          editor.dismissOneTime();
          onOpenChange(false);
        }}
      />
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
    </>
  );
}
