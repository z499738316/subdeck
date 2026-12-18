import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

export const Dialog = DialogPrimitive.Root;

const sizeMap = {
  sm: 'max-w-[480px]',
  md: 'max-w-[640px]',
  lg: 'max-w-[840px]',
  xl: 'max-w-[1080px]',
  full: 'max-w-[min(100vw-48px,1240px)] h-[calc(100dvh-32px)]',
};

export interface DialogContentProps extends React.ComponentPropsWithoutRef<
  typeof DialogPrimitive.Content
> {
  size?: keyof typeof sizeMap;
  hideClose?: boolean;
  /** 可选：关闭按钮 ref（未启用等无焦点控件状态需要显式落焦）。 */
  closeRef?: React.Ref<HTMLButtonElement>;
}

export const DialogContent = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(function DialogContent({ className, children, size = 'md', hideClose, closeRef, ...props }, ref) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="sd-dialog-overlay fixed inset-0 z-[var(--z-backdrop)] bg-overlay data-[state=closed]:opacity-0" />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          'sd-dialog-content fixed left-1/2 top-1/2 z-[var(--z-dialog)] flex max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-border-strong bg-surface-raised text-text shadow-modal max-md:inset-0 max-md:top-0 max-md:h-dvh max-md:max-h-dvh max-md:w-screen max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none max-md:pb-[env(safe-area-inset-bottom)] max-md:pt-[env(safe-area-inset-top)]',
          sizeMap[size],
          className,
        )}
        {...props}
      >
        {children}
        {hideClose ? null : (
          <DialogPrimitive.Close
            ref={closeRef}
            aria-label="关闭"
            className="absolute right-3 top-3 inline-flex size-11 items-center justify-center rounded-sm text-muted hover:bg-surface-hover hover:text-text max-md:top-[calc(0.75rem+env(safe-area-inset-top))]"
          >
            <X aria-hidden className="size-4" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
});

export const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      'flex min-h-[72px] flex-col justify-center gap-1 border-b border-border-soft px-6 py-4 pr-16',
      className,
    )}
    {...props}
  />
);

export const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      'mt-auto flex min-h-[72px] flex-col-reverse gap-2 border-t border-border-soft bg-surface-raised px-6 py-3.5 sm:flex-row sm:justify-end max-md:sticky max-md:bottom-0 max-md:z-10',
      className,
    )}
    {...props}
  />
);

export const DialogTitle = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(function DialogTitle({ className, ...props }, ref) {
  return (
    <DialogPrimitive.Title
      ref={ref}
      className={cn('text-2xl font-semibold leading-tight text-text', className)}
      {...props}
    />
  );
});

export const DialogDescription = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(function DialogDescription({ className, ...props }, ref) {
  return (
    <DialogPrimitive.Description
      ref={ref}
      className={cn('text-sm text-muted', className)}
      {...props}
    />
  );
});

export const DialogBody = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('min-h-0 flex-1 overflow-y-auto px-6 py-6', className)} {...props} />
);
