import * as React from 'react';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cn } from '@/lib/utils';

const TRACK_CLASS =
  'flex h-[20px] w-[36px] shrink-0 items-center rounded-full border border-border-control bg-surface-sunken transition-colors';
const THUMB_CLASS =
  'pointer-events-none block size-3.5 translate-x-[2px] rounded-full bg-muted transition-transform data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-on-accent';

/*
 * 默认形态：根节点 = 命中区，内层 span = 36×20 视觉轨道。
 * ≥900 根节点贴合轨道（36×20）；<900 根节点抬到 --tap-min（40×40），
 * 用等量负 margin 抵消，外部布局与视觉位置不变。焦点环画在轨道上，不随命中区变大。
 */
const DEFAULT_ROOT_CLASS =
  'peer group/switch relative inline-flex shrink-0 items-center justify-center disabled:cursor-not-allowed focus-visible:outline-none! max-lg:-mx-[calc((var(--tap-min)-36px)/2)] max-lg:-my-[calc((var(--tap-min)-20px)/2)] max-lg:size-[var(--tap-min)]';
const DEFAULT_TRACK_CLASS = cn(
  TRACK_CLASS,
  'group-disabled/switch:border-border group-disabled/switch:bg-surface-active',
  'group-data-[state=checked]/switch:border-accent-fill group-data-[state=checked]/switch:bg-accent-fill',
  'group-focus-visible/switch:outline-2 group-focus-visible/switch:outline-offset-2 group-focus-visible/switch:outline-focus',
);

export interface SwitchProps extends React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root> {
  /**
   * 卡片头部使用：根节点在所有宽度都是 40×40 触控命中区（AC-A4），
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
    <SwitchPrimitive.Root ref={ref} className={cn(DEFAULT_ROOT_CLASS, className)} {...props}>
      <span data-slot="switch-track" className={DEFAULT_TRACK_CLASS}>
        <SwitchPrimitive.Thumb className={THUMB_CLASS} />
      </span>
    </SwitchPrimitive.Root>
  );
});
