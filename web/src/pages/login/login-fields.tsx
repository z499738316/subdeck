import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { UseFormRegisterReturn } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function Field({
  id: idProp,
  label,
  error,
  hint,
  children,
}: {
  id?: string;
  label: string;
  error?: string;
  hint?: string;
  children: (id: string, describedBy: string | undefined) => ReactNode;
}) {
  const id = idProp ?? `auth-${label}`;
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

function FieldHint({ id, error, hint }: { id: string; error?: string; hint?: string }) {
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

function passwordVisibilityToggle(visible: boolean, onToggle: () => void) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-lg"
      className="absolute right-0 top-1/2 size-11 -translate-y-1/2 text-muted hover:text-text"
      aria-label={visible ? '隐藏密码' : '显示密码'}
      aria-pressed={visible}
      onClick={onToggle}
    >
      {visible ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
    </Button>
  );
}

export function PasswordField({
  id,
  label,
  autoComplete,
  error,
  hint,
  busy,
  registration,
}: {
  id: string;
  label: string;
  autoComplete: string;
  error?: string;
  hint?: string;
  busy?: boolean;
  registration: UseFormRegisterReturn;
}) {
  const [visible, setVisible] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;

  useEffect(() => {
    if (busy) setVisible(false);
  }, [busy]);

  return (
    <div
      ref={wrapperRef}
      className="flex flex-col gap-1"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setVisible(false);
      }}
    >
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
          className="h-11 pr-12"
          {...registration}
        />
        {passwordVisibilityToggle(visible, () => setVisible((value) => !value))}
      </div>
      <FieldHint id={id} error={error} hint={hint} />
    </div>
  );
}
