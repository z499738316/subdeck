import type { ReactNode } from 'react';
import { PageHero } from '@/components/common/page-hero';
import { PageToolbar } from '@/components/common/page-toolbar';
import { cn } from '@/lib/utils';

/**
 * 统一列表壳（2026-11-27 紧凑页头）：统计 → 类型页签 → 筛选卡 → 内容。
 * 2026-11-28 起刷新/新建统一收进搜索行，列表页不再传 actions。
 * 功能与锚点由页面内容负责。
 */
export interface ResourceListShellProps {
  testId: string;
  /** 页面标题：仅用于 sr-only h1 与筛选工具 aria-label。 */
  title: string;
  /** 统计卡（StatStrip），位于类型页签上方。 */
  stats?: ReactNode;
  /** 类型导航（ResourceTypeNav 或同构导航），位于筛选卡外。 */
  nav?: ReactNode;
  /** 子筛选 chips（规则子类型、AI 类型/状态等）。 */
  filters?: ReactNode;
  /** 搜索 / 结果数 / 视图切换一行。 */
  toolbar?: ReactNode;
  /** 工具栏行占满筛选卡剩余宽度；搜索行内含刷新/新建时使用。 */
  toolbarFill?: boolean;
  children: ReactNode;
}

export function ResourceListShell({
  testId,
  title,
  stats,
  nav,
  filters,
  toolbar,
  toolbarFill = false,
  children,
}: ResourceListShellProps) {
  const hasBand = Boolean(filters || toolbar);
  return (
    <div className="flex flex-col" data-testid={testId}>
      <PageHero title={title} />
      {stats ? <div className="mb-8">{stats}</div> : null}
      {nav ? <div className="mb-4">{nav}</div> : null}
      {hasBand ? (
        <PageToolbar ariaLabel={`${title}筛选与工具`} className="mb-6">
          {filters ? <div className="flex w-full min-w-0 flex-col gap-3">{filters}</div> : null}
          {toolbar ? (
            <div
              className={cn('flex min-w-0 flex-wrap items-center gap-2', toolbarFill && 'flex-1')}
            >
              {toolbar}
            </div>
          ) : null}
        </PageToolbar>
      ) : null}
      <div className="flex flex-col gap-6">{children}</div>
    </div>
  );
}
