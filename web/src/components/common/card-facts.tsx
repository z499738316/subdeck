import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface CardFact {
  label: string;
  value: ReactNode;
  title?: string;
}

/**
 * 卡片事实区：最多 3 项，缺数据整项省略（不显示 —，避免占位噪声）。
 * `wrap` 用于长值（如订阅流量），允许换行而不是省略号；默认仍单行截断。
 */
export function CardFacts({
  items,
  testId,
  wrap = false,
}: {
  items: CardFact[];
  testId?: string;
  wrap?: boolean;
}) {
  const visible = items.filter((item) => item.value !== null && item.value !== undefined);
  if (!visible.length) return null;
  return (
    <dl className="sd-card-facts" data-testid={testId}>
      {visible.slice(0, 3).map((item, index) => (
        <div key={`${item.label}-${index}`}>
          <dt className="truncate text-hint text-dim">{item.label}</dt>
          <dd
            className={cn(
              'mt-0.5 text-[14px] font-semibold leading-[1.4] text-text',
              wrap ? 'break-words' : 'truncate',
            )}
            title={item.title}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
