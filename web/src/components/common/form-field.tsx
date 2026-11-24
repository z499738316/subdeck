import * as React from 'react';
import { cn } from '@/lib/utils';

export interface FormFieldProps {
  label: string;
  htmlFor?: string;
  required?: boolean;
  hint?: React.ReactNode;
  error?: string | null;
  counter?: string;
  disabledReason?: string;
  children: React.ReactNode;
  className?: string;
  hideLabel?: boolean;
}

function renderFieldLabel({
  id,
  label,
  hideLabel,
  required,
  counter,
}: {
  id: string;
  label: string;
  hideLabel?: boolean;
  required?: boolean;
  counter?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <label
        htmlFor={id}
        className={cn('text-label font-medium text-text-soft', hideLabel && 'sr-only')}
      >
        {label}
        {required ? (
          <span className="ml-0.5 text-danger" aria-hidden>
            *
          </span>
        ) : null}
      </label>
      {counter ? <span className="font-mono text-meta text-dim num">{counter}</span> : null}
    </div>
  );
}

export function FormField({
  label,
  htmlFor,
  required,
  hint,
  error,
  counter,
  disabledReason,
  children,
  className,
  hideLabel,
}: FormFieldProps) {
  const generatedId = React.useId();
  const id = htmlFor || generatedId;
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [error ? errorId : null, hint || disabledReason ? hintId : null]
    .filter(Boolean)
    .join(' ');

  let control = children;
  if (React.isValidElement(children)) {
    control = React.cloneElement(children as React.ReactElement<Record<string, unknown>>, {
      id,
      'aria-invalid': error ? true : undefined,
      'aria-describedby': describedBy || undefined,
    });
  }

  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      {renderFieldLabel({ id, label, hideLabel, required, counter })}
      {control}
      {disabledReason ? (
        <p id={hintId} className="text-meta text-warn">
          {disabledReason}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-meta text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
