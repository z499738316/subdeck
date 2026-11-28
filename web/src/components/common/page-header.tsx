import * as React from 'react';
import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';

/**
 * 统一页头（02-ui §4.2）：H1 30/34 + 一行说明 15 + 右侧操作 40/44。
 * 删除章节号/eyebrow/场景头；编辑器/详情用 back；面包屑由壳顶栏统一承担。
 */
export interface PageHeaderProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  back?: { to: string; label: string };
  /** 标题旁的类型徽标/状态灯（详情/编辑器）。 */
  titleAddon?: React.ReactNode;
  className?: string;
  actionsClassName?: string;
}

function BackLink({ back }: { back: { to: string; label: string } }) {
  return (
    <Link
      to={back.to}
      className="mb-2 inline-flex min-h-10 items-center gap-1.5 text-label text-muted hover:text-text"
    >
      <ArrowLeft aria-hidden className="size-4" />
      {back.label}
    </Link>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  back,
  titleAddon,
  className,
  actionsClassName,
}: PageHeaderProps) {
  return (
    <div className={cn('mb-6', className)}>
      {back ? <BackLink back={back} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <h1 className="min-w-0 truncate text-title-lg font-semibold text-text">{title}</h1>
          {titleAddon ? (
            <span className="flex shrink-0 items-center gap-1.5">{titleAddon}</span>
          ) : null}
        </div>
        {actions ? (
          <div
            className={cn(
              'flex shrink-0 flex-wrap items-center gap-2 max-md:w-full max-md:justify-end',
              actionsClassName,
            )}
          >
            {actions}
          </div>
        ) : null}
      </div>
      {description ? (
        <p
          className="mt-1.5 max-w-[var(--layout-prose)] text-body text-muted [display:-webkit-box] [-webkit-line-clamp:2] [-webkit-box-orient:vertical] overflow-hidden"
          title={typeof description === 'string' ? description : undefined}
        >
          {description}
        </p>
      ) : null}
    </div>
  );
}
