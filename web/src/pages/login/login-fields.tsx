import { Eye, EyeOff } from 'lucide-react';
import type { ReactNode } from 'react';
import type { UseFormRegisterReturn } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function Field({
  label,
  error,
  hint,
  children,
}: {
  label: string;
  error?: string;
  hint?: string;
  children: (id: string, describedBy: string | undefined) => ReactNode;
}) {
  const id = `auth-${label}`;
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-label font-medium text-text-soft">
        {label}
      </label>
      {children(id, describedBy)}
      <FieldHint id={id} error={error} hint={hint} />
    </div>
  );
}

export function FieldHint({ id, error, hint }: { id: string; error?: string; hint?: string }) {
  if (error) {
    return (
      <p id={`${id}-error`} role="alert" className="text-meta text-danger">
        {error}
      </p>
    );
  }
  if (hint) {
    return (
      <p id={`${id}-hint`} className="text-meta text-muted">
        {hint}
      </p>
    );
  }
  return null;
}

export function PasswordField({
  id,
  label,
  autoComplete,
  error,
  hint,
  visible,
  onToggle,
  registration,
}: {
  id: string;
  label: string;
  autoComplete: string;
  error?: string;
  hint?: string;
  visible: boolean;
  onToggle: () => void;
  registration: UseFormRegisterReturn;
}) {
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-label font-medium text-text-soft">
        {label}
      </label>
      <div className="relative">
        <Input
          id={id}
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          aria-describedby={describedBy}
          aria-invalid={Boolean(error) || undefined}
          className="pr-11"
          {...registration}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="absolute right-1 top-1/2 -translate-y-1/2"
          aria-label={visible ? '隐藏密码' : '显示密码'}
          onClick={onToggle}
        >
          {visible ? (
            <EyeOff aria-hidden className="size-4" />
          ) : (
            <Eye aria-hidden className="size-4" />
          )}
        </Button>
      </div>
      <FieldHint id={id} error={error} hint={hint} />
    </div>
  );
}
