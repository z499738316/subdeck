import type { ReactNode } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import { cn } from '@/lib/utils';

export function Alert({
  tone = 'info',
  title,
  children,
  className,
}: {
  tone?: 'info' | 'warn' | 'danger' | 'success';
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2 rounded-sm border px-3 py-2 text-body',
        tone === 'warn' && 'border-warn/40 bg-warn-soft text-text-soft',
        tone === 'danger' && 'border-danger/40 bg-danger-soft text-danger',
        tone === 'success' && 'border-success/40 bg-success-soft text-text-soft',
        tone === 'info' && 'border-border-strong bg-surface-sunken text-text-soft',
        className,
      )}
    >
      {tone === 'warn' || tone === 'danger' ? (
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      ) : (
        <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
      )}
      <div className="min-w-0">
        {title ? <div className="font-medium text-text">{title}</div> : null}
        {children ? <div className="text-meta text-muted">{children}</div> : null}
      </div>
    </div>
  );
}

export function InlineNote({ children }: { children: ReactNode }) {
  return <p className="text-meta text-muted">{children}</p>;
}

export function FieldGroup({
  title,
  children,
  description,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <fieldset className="flex flex-col gap-2 rounded-sm border border-border-soft p-3">
      <legend className="px-1 text-label font-semibold text-text">{title}</legend>
      {description ? <p className="text-meta text-muted">{description}</p> : null}
      {children}
    </fieldset>
  );
}
