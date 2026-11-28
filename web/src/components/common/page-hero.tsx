import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface PageHeroProps {
  /** 页面标题：只作为可访问性 h1（sr-only），不再视觉渲染。 */
  title: string;
  actions?: ReactNode;
  /** 可选 meta（版本等），与操作同处一条紧凑行。 */
  meta?: ReactNode;
  className?: string;
}

/**
 * 紧凑页头（2026-11-27 用户反馈）：菜单/面包屑已显示页面名，不再渲染 eyebrow、图标、大标题与描述。
 * 保留 sr-only h1 供可访问性与测试；仅当有操作/meta 时渲染一条紧凑操作栏，否则不占高度。
 */
export function PageHero({ title, actions, meta, className }: PageHeroProps) {
  const hasBar = Boolean(actions || meta);
  return (
    <section
      aria-labelledby="page-title"
      data-testid="page-hero"
      className={cn(
        hasBar ? 'mb-4 flex min-h-11 flex-wrap items-center gap-2' : 'sr-only',
        className,
      )}
    >
      <h1 id="page-title" data-testid="page-hero-title" className="sr-only">
        {title}
      </h1>
      {meta ? <div className="text-meta text-dim">{meta}</div> : null}
      {actions ? (
        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2 max-md:w-full max-md:justify-stretch">
          {actions}
        </div>
      ) : null}
    </section>
  );
}
