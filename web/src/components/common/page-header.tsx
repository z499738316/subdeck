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
  breadcrumb?: { label: string; to?: string }[];
  variant?: 'page' | 'compact';
  className?: string;
}

export function PageHeader({
  index,
  eyebrow,
  title,
  description,
  actions,
  back,
  breadcrumb,
  variant = 'page',
  className,
}: PageHeaderProps) {
  return (
    <header className={cn('mb-5', className)}>
      {breadcrumb?.length ? (
        <nav
          aria-label="面包屑"
          className="mb-2 flex flex-wrap items-center gap-1.5 text-meta text-muted"
        >
          {breadcrumb.map((item, itemIndex) => (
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
      ) : null}
      {back ? (
        <Link
          to={back.to}
          className="mb-2 inline-flex h-10 items-center gap-1.5 text-label text-muted hover:text-text"
        >
          <ArrowLeft aria-hidden className="size-4" />
          {back.label}
        </Link>
      ) : null}
      <div
        className={cn(
          'flex flex-wrap items-end justify-between gap-3',
          variant === 'compact' && 'items-center',
        )}
      >
        <div className="min-w-0">
          {index || eyebrow ? (
            <div className="mb-1 flex flex-wrap items-center gap-2">
              {index ? (
                <span className="font-mono text-meta font-semibold tracking-label text-accent">
                  {index}
                </span>
              ) : null}
              {eyebrow ? <span className="eyebrow">{eyebrow}</span> : null}
            </div>
          ) : null}
          <h1
            className={cn(
              'font-bold text-text',
              variant === 'page' ? 'text-title-lg' : 'text-title',
            )}
          >
            {title}
          </h1>
          {description ? (
            <p className="mt-1 max-w-[760px] text-body text-muted">{description}</p>
          ) : null}
        </div>
        {actions ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2 max-lg:w-full">{actions}</div>
        ) : null}
      </div>
    </header>
  );
}
