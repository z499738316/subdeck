/**
 * 通用侧边抽屉（批次 4 新增，02-ui §12.2）：仓库此前没有现成抽屉组件，
 * 各页面覆写弹窗样式且关闭后焦点会丢。本组件基于 Radix Dialog 实现：
 * ≥720 靠右停靠通高、<720 全屏；打开焦点落标题，Esc/关闭按钮关闭后回到入口。
 * 只给新页面用，旧页面抽屉不动。
 */
import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

const widthMap = {
  /** 窄宽 400：历史对话、工作台栏。 */
  narrow: 'w-[min(400px,100vw)]',
  /** 中宽 560：待审批、触发器详情。 */
  medium: 'w-[min(560px,100vw)]',
  /** 宽 720：触发器运行视图（批次 3；min(720px,100vw)）。 */
  wide: 'w-[min(720px,100vw)]',
} as const;

export interface SideDrawerProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  description?: string;
  width?: keyof typeof widthMap;
  /** 关闭后焦点回归的入口元素（抽屉由该按钮打开）。 */
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  /** 标题右侧内联附件（批次 3：状态芯片；随标题换行）。 */
  titleAddon?: React.ReactNode;
  /** 滚动区之外的固定底部（批次 3：触发器详情「在对话中修改」）。 */
  footer?: React.ReactNode;
  children: React.ReactNode;
}

/** 抽屉头部：可编程聚焦的标题（可附 titleAddon）与可选说明。 */
function DrawerHeader({
  titleId,
  descriptionId,
  title,
  description,
  titleAddon,
}: {
  titleId: string;
  descriptionId: string;
  title: string;
  description?: string;
  titleAddon?: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="flex min-h-[72px] flex-col justify-center gap-1 border-b border-border-soft px-6 py-4 pr-16">
      <DialogPrimitive.Title
        id={titleId}
        tabIndex={-1}
        className="flex items-center gap-2 text-lg font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2"
      >
        {title}
        {titleAddon ? <span className="inline-flex items-center">{titleAddon}</span> : null}
      </DialogPrimitive.Title>
      {description ? (
        <DialogPrimitive.Description id={descriptionId} className="text-sm text-muted">
          {description}
        </DialogPrimitive.Description>
      ) : null}
    </div>
  );
}

export function SideDrawer({
  open,
  onOpenChange,
  title,
  description,
  width = 'narrow',
  returnFocusRef,
  titleAddon,
  footer,
  children,
}: SideDrawerProps): React.ReactElement {
  const titleId = React.useId();
  const descriptionId = React.useId();
  // Radix 关闭后把焦点还给触发器；本组件没有内部触发器，显式归还到入口。
  const handleClose = React.useCallback(
    (next: boolean) => {
      onOpenChange(next);
      if (!next && returnFocusRef) {
        // 等焦点从抽屉释放后归位。
        requestAnimationFrame(() => returnFocusRef.current?.focus());
      }
    },
    [onOpenChange, returnFocusRef],
  );
  return (
    <DialogPrimitive.Root open={open} onOpenChange={handleClose}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="sd-dialog-overlay fixed inset-0 z-[var(--z-backdrop)] bg-overlay data-[state=closed]:opacity-0" />
        <DialogPrimitive.Content
          aria-labelledby={titleId}
          aria-describedby={description ? descriptionId : undefined}
          className={cn(
            'sd-drawer fixed right-0 top-0 z-[var(--z-dialog)] flex h-dvh flex-col overflow-hidden rounded-l-xl border-l border-border-strong bg-surface-raised text-text shadow-modal max-[719px]:rounded-none',
            widthMap[width],
          )}
        >
          <DrawerHeader
            titleId={titleId}
            descriptionId={descriptionId}
            title={title}
            description={description}
            titleAddon={titleAddon}
          />
          <DialogPrimitive.Close
            aria-label="关闭"
            className="absolute right-3 top-3 inline-flex size-11 items-center justify-center rounded-sm text-muted hover:bg-surface-hover hover:text-text"
          >
            <X aria-hidden className="size-4" />
          </DialogPrimitive.Close>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">{children}</div>
          {footer ? (
            <div className="shrink-0 border-t border-border-soft px-6 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4">
              {footer}
            </div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
