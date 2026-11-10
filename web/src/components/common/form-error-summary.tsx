import * as React from 'react';
import { AlertCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface FormErrorItem {
  field: string;
  label: string;
  message: string;
}

export function FormErrorSummary({
  errors,
  onNavigate,
  className,
  focusOnMount,
}: {
  errors: FormErrorItem[];
  onNavigate?: (field: string) => void;
  className?: string;
  focusOnMount?: boolean;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (focusOnMount && errors.length) ref.current?.focus();
  }, [focusOnMount, errors.length]);

  if (!errors.length) return null;
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="alert"
      aria-labelledby="form-error-title"
      className={cn('rounded-md border border-danger/40 bg-danger-soft p-3', className)}
    >
      <div
        id="form-error-title"
        className="flex items-center gap-1.5 text-body font-semibold text-danger"
      >
        <AlertCircle aria-hidden className="size-4" />
        请修正以下 {errors.length} 项
      </div>
      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-meta text-text-soft">
        {errors.map((error) => (
          <li key={`${error.field}-${error.message}`}>
            {onNavigate ? (
              <button
                type="button"
                className="text-left underline decoration-danger/50 underline-offset-2 hover:text-danger"
                onClick={() => onNavigate(error.field)}
              >
                {error.label}：{error.message}
              </button>
            ) : (
              <>
                {error.label}：{error.message}
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
