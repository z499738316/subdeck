import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface ConsoleBandProps {
  children: ReactNode;
  className?: string;
  'aria-label'?: string;
}

/** B 方案控制台带（02-ui §2.3）：叠在场景头底边 -24px，收拢筛选/搜索/计数/视图切换。 */
export function ConsoleBand({ children, className, ...rest }: ConsoleBandProps) {
  return (
    <div className={cn('sd-console-band', className)} {...rest}>
      {children}
    </div>
  );
}
