import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { statusTone } from './attribution-model';

export function AttributionGroup({
  id,
  title,
  meta,
  children,
}: {
  id: string;
  title: string;
  meta?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={id} className="min-w-0 break-words text-label font-semibold text-text">
          {title}
        </h3>
        {meta}
      </div>
      {children}
    </section>
  );
}

export function AttributionDl({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <dl
      className={cn(
        'grid grid-cols-1 gap-x-3 gap-y-2 text-body md:grid-cols-[auto_minmax(0,1fr)]',
        className,
      )}
    >
      {children}
    </dl>
  );
}

export function AttributionRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 md:contents">
      <dt className="text-meta text-muted">{label}</dt>
      <dd className="min-w-0 break-words font-mono text-meta text-text-soft">{children}</dd>
    </div>
  );
}

export function StatusBadge({ status }: { status: number }) {
  return <Badge tone={statusTone(status)}>{status > 0 ? String(status) : '—'}</Badge>;
}
