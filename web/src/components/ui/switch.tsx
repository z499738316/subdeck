import * as React from 'react';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cn } from '@/lib/utils';

export const Switch = React.forwardRef<
  React.ComponentRef<typeof SwitchPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>
>(function Switch({ className, ...props }, ref) {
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
      <SwitchPrimitive.Thumb
        className={cn(
          'pointer-events-none block size-3.5 translate-x-[2px] rounded-full bg-muted transition-transform data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-on-accent',
        )}
      />
    </SwitchPrimitive.Root>
  );
});
