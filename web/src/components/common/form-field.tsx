import * as React from 'react';
import { cn } from '@/lib/utils';

export interface FormFieldProps {
  label: string;
  htmlFor?: string;
  /**
   * label 的 htmlFor 目标；缺省与 htmlFor/生成 id 相同。
   * 仅当控件不是 children 根元素（如包裹了容器 div）时使用，指向真正的 labelable 控件。
   */
  labelFor?: string;
  required?: boolean;
  hint?: React.ReactNode;
  error?: string | null;
  /** 错误行测试 id（可选；用于新组件稳定 testid，既有调用不变）。 */
  errorTestId?: string;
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
      {counter ? <span className="font-mono text-hint text-dim num">{counter}</span> : null}
    </div>
  );
}

export function FormField({
  label,
  htmlFor,
  labelFor,
  required,
  hint,
  error,
  errorTestId,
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
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      {renderFieldLabel({ id: labelFor || id, label, hideLabel, required, counter })}
      {control}
      {disabledReason ? (
        <p id={hintId} className="text-hint text-warn">
          {disabledReason}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-hint text-dim">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" data-testid={errorTestId} className="text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
