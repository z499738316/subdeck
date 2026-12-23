import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  RESOURCE_FILTERS,
  type FilterCounts,
  type ResourceFilterKey,
} from '@/lib/resource-type-filters';
import { FilterChip } from './filter-bar';

/** 把激活 chip 在横滚容器内居中；jsdom（宽度均为 0）或无溢出时跳过。 */
function centerActiveChip(container: HTMLDivElement | null): void {
  if (!container) return;
  const chip = container.querySelector<HTMLElement>('[data-active="true"]');
  const max = container.scrollWidth - container.clientWidth;
  if (!chip || max <= 0) return;
  const target = chip.offsetLeft - (container.clientWidth - chip.clientWidth) / 2;
  container.scrollLeft = Math.min(Math.max(target, 0), max);
}

/** 资源页「全部」tab 口径提示（裁决二）：只在悬停与读屏出现，不加常驻说明。 */
const ALL_HINT_ID = 'resource-type-nav-all-hint';

/** 资源类型主导航：资源页与 MCP 类型子视图共用；默认 push，保证浏览器返回可用。 */
export function ResourceTypeNav({
  active,
  counts,
  onNavigate,
  countDimmed,
  allHint,
}: {
  active: ResourceFilterKey;
  counts?: FilterCounts;
  onNavigate?: (to: string) => void;
  /** 缩窄态：带计数的 chip 计数降为次要色（透传 FilterChip）。 */
  countDimmed?: boolean;
  /** 「全部」chip 的悬停/读屏口径提示（如「不含代理订阅与 MCP」）；缺省不渲染。 */
  allHint?: string;
}) {
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    centerActiveChip(containerRef.current);
  }, [active]);
  const go = (to: string) => {
    if (onNavigate) onNavigate(to);
    else navigate(to);
  };
  return (
    <div
      ref={containerRef}
      className="sd-scroll-x -mx-1 overflow-x-auto px-1 py-1"
      role="group"
      aria-label="资源类型筛选"
    >
      <div className="flex w-max items-center gap-2">
        {RESOURCE_FILTERS.map((item) => {
          const isAll = item.key === 'all';
          return (
            <FilterChip
              key={item.key}
              active={active === item.key}
              count={counts ? (counts[item.key] ?? '—') : undefined}
              onClick={() => go(item.to)}
              countDimmed={countDimmed}
              title={isAll ? allHint : undefined}
              describedById={isAll && allHint ? ALL_HINT_ID : undefined}
            >
              <span data-testid={`filter-${item.key}`}>{item.label}</span>
              {isAll && allHint ? (
                <span id={ALL_HINT_ID} className="sr-only">
                  {allHint}
                </span>
              ) : null}
            </FilterChip>
          );
        })}
      </div>
    </div>
  );
}
