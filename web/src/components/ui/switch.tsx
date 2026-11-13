import * as React from 'react';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cn } from '@/lib/utils';

const TRACK_CLASS =
  'flex h-[20px] w-[36px] shrink-0 items-center rounded-full border border-border-control bg-surface-sunken transition-colors';
const THUMB_CLASS =
  'pointer-events-none block size-3.5 translate-x-[2px] rounded-full bg-muted transition-transform data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-on-accent';

export interface SwitchProps extends React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root> {
  /**
   * 卡片头部使用：根节点扩为 40×40 触控命中区（AC-A4），
   * 轨道仍为 36×20，视觉尺寸与卡片槽位几何不变。
   */
  hitArea?: 'card';
}

export const Switch = React.forwardRef<
  React.ComponentRef<typeof SwitchPrimitive.Root>,
  SwitchProps
>(function Switch({ className, hitArea, ...props }, ref) {
  if (hitArea === 'card') {
    return (
      <SwitchPrimitive.Root
        ref={ref}
        className={cn(
          'group inline-flex size-[var(--tap-min)] shrink-0 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed',
          className,
        )}
        {...props}
      >
        <span
          className={cn(
            TRACK_CLASS,
            'group-data-[state=checked]:border-accent-fill group-data-[state=checked]:bg-accent-fill',
            'group-disabled:border-border group-disabled:bg-surface-active group-disabled:opacity-55',
          )}
        >
          <SwitchPrimitive.Thumb className={THUMB_CLASS} />
        </span>
      </SwitchPrimitive.Root>
    );
  }
  return (
    <SwitchPrimitive.Root
      ref={ref}
      className={cn(
        'peer inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full border border-border-control bg-surface-sunken transition-colors disabled:cursor-not-allowed disabled:border-border disabled:bg-surface-active',
        'data-[state=checked]:border-accent-fill data-[state=checked]:bg-accent-fill',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className={THUMB_CLASS} />
    </SwitchPrimitive.Root>
  );
});
