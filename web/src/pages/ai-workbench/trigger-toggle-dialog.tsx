/**
 * 「启停经提案」说明弹窗（批次 3，02-ui §4.6）：开关不直接写库（T-F-08）——确认后
 * 预填启停草稿到输入框，发送才生成提案（待审批、高危、二次确认）。
 */
import * as React from 'react';
import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import { Button } from '@/components/ui/button';

export interface TriggerToggleDialogProps {
  pending: { name: string; next: boolean };
  onCancel(): void;
  onConfirm(): void;
  /** 可选 testid（默认 trigger-toggle-dialog；产出段复用同一弹窗传 output-toggle-dialog）。 */
  testId?: string;
}

export function TriggerToggleDialog({
  pending,
  onCancel,
  onConfirm,
  testId = 'trigger-toggle-dialog',
}: TriggerToggleDialogProps): React.ReactElement {
  const action = pending.next ? '启用' : '停用';
  return (
    <AlertDialogPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogPrimitive.Portal>
        <AlertDialogPrimitive.Overlay className="sd-dialog-overlay fixed inset-0 z-[var(--z-backdrop)] bg-overlay" />
        <AlertDialogPrimitive.Content
          data-testid={testId}
          className="sd-dialog fixed left-1/2 top-1/2 z-[var(--z-dialog)] w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border-strong bg-surface-raised p-5 text-text shadow-modal"
        >
          <AlertDialogPrimitive.Title className="text-base font-semibold">
            启停经提案
          </AlertDialogPrimitive.Title>
          <AlertDialogPrimitive.Description className="mt-2 text-body text-muted">
            开关不会直接生效。去对话发送后会生成一张{action}提案，批准后「{pending.name}
            」才会{action}。
          </AlertDialogPrimitive.Description>
          <div className="mt-4 flex justify-end gap-2">
            <AlertDialogPrimitive.Cancel asChild>
              <Button variant="secondary">取消</Button>
            </AlertDialogPrimitive.Cancel>
            <AlertDialogPrimitive.Action asChild>
              <Button onClick={onConfirm}>去对话</Button>
            </AlertDialogPrimitive.Action>
          </div>
        </AlertDialogPrimitive.Content>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  );
}
