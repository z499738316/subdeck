import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { clsx, type ClassValue } from 'clsx';
import { Loader2 } from 'lucide-react';
import { extendTailwindMerge } from 'tailwind-merge';

/*
 * tailwind-merge 默认只认识 t-shirt 字号（text-sm 等），会把项目自定义字号
 * `text-label`/`text-body` 误判为颜色类，与 `text-on-danger` 同组冲突并丢掉先出现者；
 * cva 的 size 类在 variant 之后输出，Button 的文字色工具类因此被吞掉（AC-01 根因之一）。
 * 这里只为 Button 的类合并补充字号分组，其他组件的合并行为保持不变。
 */
const buttonTwMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: [
            'meta',
            'label',
            'body',
            'body-lg',
            'title-sm',
            'title',
            'title-lg',
            'display',
            'code',
          ],
        },
      ],
    },
  },
});

function buttonCn(...inputs: ClassValue[]): string {
  return buttonTwMerge(clsx(inputs));
}

const buttonVariants = cva(
  'sd-pressable inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-sm border font-semibold transition-colors duration-[var(--duration-fast)] disabled:pointer-events-none',
  {
    variants: {
      variant: {
        primary:
          'border-accent-fill bg-accent-fill text-on-accent hover:border-accent-strong hover:bg-accent-strong disabled:border-border disabled:bg-surface-active disabled:text-dim',
        secondary:
          'border-border-control bg-surface-raised text-text hover:border-border-control-hover hover:bg-surface-hover disabled:border-border disabled:bg-surface-sunken disabled:text-dim',
        outline:
          'border-border-control bg-transparent text-text-soft hover:bg-surface-hover hover:text-text disabled:border-border disabled:text-dim',
        ghost:
          'border-transparent bg-transparent text-text-soft hover:bg-surface-hover hover:text-text disabled:text-dim',
        danger:
          'border-danger-strong bg-danger-strong text-on-danger hover:border-danger hover:bg-danger disabled:border-border disabled:bg-surface-active disabled:text-dim',
        'danger-outline':
          'border-danger bg-transparent text-danger hover:bg-danger-soft disabled:border-border disabled:text-dim',
        link: 'border-transparent bg-transparent px-0 text-accent underline-offset-4 hover:underline disabled:text-dim',
      },
      size: {
        sm: 'h-[28px] px-2.5 text-label max-lg:h-[var(--tap-min)]',
        md: 'h-[34px] px-3 text-label max-lg:h-[var(--tap-min)]',
        lg: 'h-[40px] px-4 text-body max-lg:h-11',
        'icon-sm': 'h-[28px] w-[28px] p-0 max-lg:h-[var(--tap-min)] max-lg:w-[var(--tap-min)]',
        icon: 'h-[32px] w-[32px] p-0 max-lg:h-[var(--tap-min)] max-lg:w-[var(--tap-min)]',
        'icon-lg': 'h-[40px] w-[40px] p-0',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
  loadingLabel?: string;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, asChild, loading, loadingLabel, children, disabled, type, ...props },
  ref,
) {
  const Comp = asChild ? Slot : 'button';
  if (asChild) {
    return (
      <Comp ref={ref} className={buttonCn(buttonVariants({ variant, size }), className)} {...props}>
        {children}
      </Comp>
    );
  }
  return (
    <button
      ref={ref}
      type={type || 'button'}
      className={buttonCn(buttonVariants({ variant, size }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : null}
      {loading ? loadingLabel || children : children}
    </button>
  );
});

export { buttonVariants };
