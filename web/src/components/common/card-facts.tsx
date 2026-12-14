import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface CardFactProgress {
  /** 0–1；<=0 不画条。 */
  value: number;
  tone: 'success' | 'warn' | 'danger';
}

export interface CardFact {
  label: string;
  value: ReactNode;
  title?: string;
  /** 格底 2px 进度条（aria-hidden），只作辅助；数值必须可见。 */
  progress?: CardFactProgress;
}

const PROGRESS_TONE: Record<CardFactProgress['tone'], string> = {
  success: 'bg-success',
  warn: 'bg-warn',
  danger: 'bg-danger',
};

function progressWidth(progress: CardFactProgress | undefined): number {
  if (!progress || progress.value <= 0) return 0;
  return Math.max(0, Math.min(1, progress.value)) * 100;
}

/**
 * 卡片事实区（统一骨架 ④）：固定 1 行 × 3 等分，缺项留空轨道，不补「—」。
 * 0 项也渲染空 dl（aria-hidden），保证同行卡数据格高度一致。
 */
export function CardFacts({ items, testId }: { items: CardFact[]; testId?: string }) {
  const visible = items
    .filter((item) => item.value !== null && item.value !== undefined)
    .slice(0, 3);
  if (!visible.length) {
    return (
      <dl className="sd-card-facts" data-slot="facts" data-testid={testId} aria-hidden="true" />
    );
  }
  return (
    <dl className="sd-card-facts" data-slot="facts" data-testid={testId}>
      {visible.map((item, index) => {
        const width = progressWidth(item.progress);
        return (
          <div key={`${item.label}-${index}`}>
            <dt className="truncate text-hint text-dim">{item.label}</dt>
            <dd
              className="mt-0.5 truncate text-[14px] font-semibold leading-[1.4] text-text"
              title={item.title}
            >
              {item.value}
            </dd>
            {item.progress && width > 0 ? (
              <span
                aria-hidden
                data-testid={testId ? `${testId}-progress` : undefined}
                className={cn('sd-card-fact-progress', PROGRESS_TONE[item.progress.tone])}
                style={{ width: `${width}%` }}
              />
            ) : null}
          </div>
        );
      })}
    </dl>
  );
}
