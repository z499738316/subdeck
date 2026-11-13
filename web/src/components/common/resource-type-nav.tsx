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

/** 资源类型主导航：资源页与 MCP 类型子视图共用；默认 push，保证浏览器返回可用。 */
export function ResourceTypeNav({
  active,
  counts,
  onNavigate,
}: {
  active: ResourceFilterKey;
  counts?: FilterCounts;
  onNavigate?: (to: string) => void;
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
        {RESOURCE_FILTERS.map((item) => (
          <FilterChip
            key={item.key}
            active={active === item.key}
            count={counts ? (counts[item.key] ?? '—') : undefined}
            onClick={() => go(item.to)}
          >
            <span data-testid={`filter-${item.key}`}>{item.label}</span>
          </FilterChip>
        ))}
      </div>
    </div>
  );
}
