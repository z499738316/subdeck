import type { ReactNode } from 'react';
import { PageHeader, type PageHeaderProps } from '@/components/common/page-header';
import { cn } from '@/lib/utils';

export type SceneHeaderVariant = 'full' | 'compact';

export type SceneHeaderProps = Omit<
  PageHeaderProps,
  'variant' | 'className' | 'indexClassName' | 'backPlacement'
> & {
  /**
   * full：资源/聚合/MCP 列表页（场景层 + 漂移 + 状态胶囊 + 章节号视差）；
   * compact：设置/AI/日志（静态暖光，无粒子/聚光/视差）。
   */
  variant?: SceneHeaderVariant;
  /** compact 高度档位：default 96（≥720），ai 112（≥720）；<720 统一 88。 */
  compactSize?: 'default' | 'ai';
  /** 只读状态胶囊内容（已有 counts）；仅 full 且 390 以上显示。 */
  pill?: ReactNode;
  className?: string;
  sceneClassName?: string;
};

/**
 * B 方案场景头（02-ui §2.2 / 00-request 返工决策）：
 * 高度固定（full 128/144/152/144，compact 88/96/112），保证首屏密度与 CLS；
 * 内容超出时只压缩次要说明，不裁切标题与操作。
 */
export function SceneHeader({
  variant = 'full',
  compactSize = 'default',
  pill,
  className,
  sceneClassName,
  ...headerProps
}: SceneHeaderProps) {
  const isFull = variant === 'full';
  return (
    <section
      className={cn(
        'sd-scene',
        isFull ? 'sd-scene-full' : 'sd-scene-compact',
        '-mx-[var(--layout-gutter-sm)] md:-mx-[var(--layout-gutter-md)] xl:-mx-[var(--layout-gutter)]',
        className,
      )}
      data-scene-header={variant}
      data-scene-size={isFull ? undefined : compactSize}
    >
      <span aria-hidden className={cn('sd-scene-glow', isFull && 'sd-scene-drift')} />
      <div
        className={cn(
          'sd-scene-inner relative z-[1] flex h-full flex-col justify-end',
          'px-[var(--layout-gutter-sm)] pt-4 pb-5 md:px-[var(--layout-gutter-md)] xl:px-[var(--layout-gutter)]',
          sceneClassName,
        )}
      >
        <PageHeader
          {...headerProps}
          variant={isFull ? 'page' : 'compact'}
          backPlacement="inline"
          indexClassName={isFull ? 'sd-scene-parallax' : undefined}
          descriptionClassName="sd-scene-desc"
          actionsClassName="sd-scene-actions"
          metaExtra={
            isFull && pill ? (
              <span aria-hidden="true" className="sd-scene-pill">
                {pill}
              </span>
            ) : undefined
          }
          className="mb-0"
        />
      </div>
    </section>
  );
}
