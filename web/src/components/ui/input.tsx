import * as React from 'react';
import { cn } from '@/lib/utils';

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(function Input({ className, type = 'text', ...props }, ref) {
  return (
    <input
      ref={ref}
      type={type}
      className={cn(
        'h-[34px] w-full rounded-sm border border-border-control bg-surface-sunken px-2.5 text-body text-text placeholder:text-dim hover:border-border-control-hover disabled:border-border disabled:bg-surface-active disabled:text-dim max-lg:h-11 max-md:text-[16px]',
        'aria-[invalid=true]:border-danger aria-[invalid=true]:bg-danger-soft',
        className,
      )}
      {...props}
    />
  );
});

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(function Textarea({ className, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn(
        'min-h-[96px] w-full resize-y rounded-sm border border-border-control bg-surface-sunken px-2.5 py-2 text-body text-text placeholder:text-dim hover:border-border-control-hover disabled:border-border disabled:bg-surface-active disabled:text-dim max-md:text-[16px]',
        'aria-[invalid=true]:border-danger aria-[invalid=true]:bg-danger-soft',
        className,
      )}
      {...props}
    />
  );
});

export const NativeSelect = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(function NativeSelect({ className, children, ...props }, ref) {
  return (
    <select
      ref={ref}
      className={cn(
        'h-[34px] w-full rounded-sm border border-border-control bg-surface-sunken px-2.5 text-body text-text hover:border-border-control-hover disabled:border-border disabled:bg-surface-active disabled:text-dim max-lg:h-11 max-md:text-[16px]',
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
});
