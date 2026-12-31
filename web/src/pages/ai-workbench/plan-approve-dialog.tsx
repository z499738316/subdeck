/**
 * 整体确认弹窗（Phase 4 批 6，02-ui §3.2）：逐步清单（动作类别 / 风险 / 需二次确认）；
 * 取消为初始焦点；确认值只由按钮点击产生、绑定运行编号、用后即弃；Esc 关闭回主按钮。
 */
import * as React from 'react';
import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import { Lock } from 'lucide-react';
import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import type { PlanDialogItem } from './plan-model';

export interface PlanApproveDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  runId: number;
  title: string;
  body: string;
  items: PlanDialogItem[];
  confirmRef: React.RefObject<{ runId: number } | null>;
  onConfirm(): void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
}

function DialogStepItem({ item }: { item: PlanDialogItem }): React.ReactElement {
  return (
    <li
      data-testid="plan-approve-step"
      className="rounded-sm border border-border-soft bg-surface p-2"
    >
      <div className="truncate text-text" title={`${item.number} · ${item.title}`}>
        {item.stepNo}. {item.number} · {item.title}
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-meta text-muted">
        <span>
          {item.kindLabel} · {item.riskLabel}
        </span>
        {item.requiresConfirm ? (
          <span className="inline-flex items-center gap-0.5 text-warn">
            <Lock aria-hidden className="size-3.5 shrink-0" />
            需二次确认
          </span>
        ) : null}
      </div>
    </li>
  );
}

function PlanApproveActions({
  runId,
  confirmRef,
  onOpenChange,
  onConfirm,
}: {
  runId: number;
  confirmRef: React.RefObject<{ runId: number } | null>;
  onOpenChange(open: boolean): void;
  onConfirm(): void;
}): React.ReactElement {
  return (
    <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <AlertDialogCancel asChild>
        {/* eslint-disable-next-line jsx-a11y/no-autofocus -- 02-ui §3.2 取消为初始焦点（AlertDialog 主操作前置保护）。 */}
        <Button variant="secondary" className="h-10 max-lg:h-11" autoFocus>
          取消
        </Button>
      </AlertDialogCancel>
      <AlertDialogAction asChild>
        <Button
          variant="secondary"
          className="h-10 max-lg:h-11 border border-danger text-danger hover:bg-danger-soft"
          data-testid="plan-approve-accept"
          onClick={(event) => {
            event.preventDefault();
            const bound = confirmRef.current;
            confirmRef.current = null;
            onOpenChange(false);
            if (bound === null || bound.runId !== runId) return;
            onConfirm();
          }}
        >
          确认执行
        </Button>
      </AlertDialogAction>
    </div>
  );
}

function PlanDialogDescription({
  body,
  items,
}: {
  body: string;
  items: PlanDialogItem[];
}): React.ReactElement {
  return (
    <AlertDialogDescription asChild>
      <div className="space-y-2">
        <p>{body}</p>
        <ul
          aria-label="将执行的步骤"
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 清单 max-h 40dvh 内滚，键盘用户须可聚焦后用方向键滚动（02-ui §3.2）。
          tabIndex={0}
          data-testid="plan-approve-steps"
          className="max-h-[40dvh] space-y-1.5 overflow-y-auto rounded-sm border border-border-soft p-1.5"
        >
          {items.map((item) => (
            <DialogStepItem key={item.stepNo} item={item} />
          ))}
        </ul>
      </div>
    </AlertDialogDescription>
  );
}

export function PlanApproveDialog({
  open,
  onOpenChange,
  runId,
  title,
  body,
  items,
  confirmRef,
  onConfirm,
  returnFocusRef,
}: PlanApproveDialogProps): React.ReactElement {
  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        data-testid="plan-approve-dialog"
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef?.current ?? null;
          if (target === null) return;
          event.preventDefault();
          target.focus();
        }}
      >
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <PlanDialogDescription body={body} items={items} />
        <PlanApproveActions
          runId={runId}
          confirmRef={confirmRef}
          onOpenChange={onOpenChange}
          onConfirm={onConfirm}
        />
      </AlertDialogContent>
    </AlertDialogPrimitive.Root>
  );
}
