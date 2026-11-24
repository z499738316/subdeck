import * as React from 'react';
import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';

export interface PageHeaderProps {
  index?: string;
  eyebrow?: string;
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  back?: { to: string; label: string };
  /** 返回链接位置：block（默认，独立一行）或 inline（与章节号/eyebrow 同排，压缩固定高度场景头）。 */
  backPlacement?: 'block' | 'inline';
  breadcrumb?: { label: string; to?: string }[];
  variant?: 'page' | 'compact';
  /** 章节号/eyebrow 同一行右侧附加内容（场景头状态胶囊）；计入空判断并 shrink-0。 */
  metaExtra?: React.ReactNode;
  /** 章节号额外类名（B 方案场景头用于挂 `sd-scene-parallax` 视差层）。 */
  indexClassName?: string;
  /** 说明/操作额外类名（场景头用于 390 密度压缩）。 */
  descriptionClassName?: string;
  actionsClassName?: string;
  className?: string;
}

function HeaderMeta({
  index,
  eyebrow,
  indexClassName,
  back,
  metaExtra,
}: {
  index?: string;
  eyebrow?: string;
  indexClassName?: string;
  back?: { to: string; label: string };
  metaExtra?: React.ReactNode;
}) {
  if (!index && !eyebrow && !back && !metaExtra) return null;
  return (
    <div className="mb-1 flex flex-wrap items-center gap-2">
      {back ? (
        <Link
          to={back.to}
          className="inline-flex items-center gap-1 text-label text-muted hover:text-text"
        >
          <ArrowLeft aria-hidden className="size-3.5" />
          {back.label}
        </Link>
      ) : null}
      {back && (index || eyebrow) ? (
        <span aria-hidden className="text-dim">
          /
        </span>
      ) : null}
      {index ? (
        <span
          className={cn(
            'font-mono text-meta font-semibold tracking-label text-accent',
            indexClassName,
          )}
        >
          {index}
        </span>
      ) : null}
      {eyebrow ? <span className="eyebrow">{eyebrow}</span> : null}
      {metaExtra ? <span className="ml-auto shrink-0">{metaExtra}</span> : null}
    </div>
  );
}

function BreadcrumbNav({ items }: { items: { label: string; to?: string }[] }) {
  return (
    <nav
      aria-label="面包屑"
      className="mb-2 flex flex-wrap items-center gap-1.5 text-meta text-muted"
    >
      {items.map((item, itemIndex) => (
        <React.Fragment key={`${item.label}-${itemIndex}`}>
          {itemIndex > 0 ? <span aria-hidden>/</span> : null}
          {item.to ? (
            <Link className="hover:text-text" to={item.to}>
              {item.label}
            </Link>
          ) : (
            <span>{item.label}</span>
          )}
        </React.Fragment>
      ))}
    </nav>
  );
}

interface HeaderRowProps {
  index?: string;
  eyebrow?: string;
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  back?: { to: string; label: string };
  backPlacement: 'block' | 'inline';
  variant: 'page' | 'compact';
  indexClassName?: string;
  descriptionClassName?: string;
  actionsClassName?: string;
  metaExtra?: React.ReactNode;
}

function renderHeaderRow(props: HeaderRowProps) {
  return (
    <div
      className={cn(
        'sd-header-row flex flex-wrap items-end justify-between gap-3',
        props.variant === 'compact' && 'items-center',
      )}
    >
      <div className="min-w-0">
        <HeaderMeta
          index={props.index}
          eyebrow={props.eyebrow}
          indexClassName={props.indexClassName}
          back={props.backPlacement === 'inline' ? props.back : undefined}
          metaExtra={props.metaExtra}
        />
        <h1
          className={cn(
            'font-bold text-text',
            props.variant === 'page' ? 'text-title-lg' : 'text-title',
          )}
        >
          {props.title}
        </h1>
        {props.description ? (
          <p className={cn('mt-1 max-w-[760px] text-body text-muted', props.descriptionClassName)}>
            {props.description}
          </p>
        ) : null}
      </div>
      {props.actions ? (
        <div
          className={cn(
            'flex shrink-0 flex-wrap items-center gap-2 max-lg:w-full',
            props.actionsClassName,
          )}
        >
          {props.actions}
        </div>
      ) : null}
    </div>
  );
}

export function PageHeader({
  index,
  eyebrow,
  title,
  description,
  actions,
  back,
  backPlacement = 'block',
  breadcrumb,
  variant = 'page',
  indexClassName,
  descriptionClassName,
  actionsClassName,
  metaExtra,
  className,
}: PageHeaderProps) {
  return (
    <header className={cn('mb-5', className)}>
      {breadcrumb?.length ? <BreadcrumbNav items={breadcrumb} /> : null}
      {back && backPlacement === 'block' ? (
        <Link
          to={back.to}
          className="mb-2 inline-flex h-10 items-center gap-1.5 text-label text-muted hover:text-text"
        >
          <ArrowLeft aria-hidden className="size-4" />
          {back.label}
        </Link>
      ) : null}
      {renderHeaderRow({
        index,
        eyebrow,
        title,
        description,
        actions,
        back,
        backPlacement,
        variant,
        indexClassName,
        descriptionClassName,
        actionsClassName,
        metaExtra,
      })}
    </header>
  );
}
