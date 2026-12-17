import { ConfirmDialog } from '@/components/common/confirm-dialog';

interface ToolsConfirmDialogsProps {
  resetOpen: boolean;
  onResetOpenChange: (open: boolean) => void;
  builtin: boolean;
  resetting: boolean;
  resetError: string | null;
  onConfirmReset: () => void;
  discardOpen: boolean;
  onDiscardOpenChange: (open: boolean) => void;
  onConfirmDiscard: () => void;
}

export function ToolsConfirmDialogs(props: ToolsConfirmDialogsProps) {
  return (
    <>
      <ConfirmDialog
        open={props.resetOpen}
        onOpenChange={props.onResetOpenChange}
        title="恢复默认工具开关？"
        description={
          props.builtin
            ? '内置 MCP 的全部工具开关会立即恢复默认并通知已连接客户端；此操作不可撤销。'
            : '全部工具开关将恢复默认并立即保存，保存后通知已连接客户端；当前未保存的修改会丢弃。'
        }
        tone="danger"
        confirmLabel={props.builtin ? '恢复默认' : '恢复默认并保存'}
        loading={props.resetting}
        error={!props.builtin && props.resetError ? `恢复默认失败：${props.resetError}` : null}
        onConfirm={props.onConfirmReset}
      />
      <ConfirmDialog
        open={props.discardOpen}
        onOpenChange={props.onDiscardOpenChange}
        title="放弃未保存的工具开关？"
        description="关闭后当前草稿会丢失，已保存的设置不受影响。"
        tone="danger"
        confirmLabel="放弃并关闭"
        onConfirm={props.onConfirmDiscard}
      />
    </>
  );
}
