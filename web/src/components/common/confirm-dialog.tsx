import * as React from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  requireCheckbox?: string;
  loading?: boolean;
  error?: string | null;
  onConfirm: () => void;
  children?: React.ReactNode;
}

function renderRequireCheckbox({
  label,
  checked,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  onCheckedChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5">
      <Checkbox
        id="confirm-checkbox"
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      <Label htmlFor="confirm-checkbox" className="text-body leading-snug text-text-soft">
        {label}
      </Label>
    </div>
  );
}

function renderDialogActions({
  loading,
  tone,
  blocked,
  confirmLabel,
  cancelLabel,
  onConfirm,
}: {
  loading?: boolean;
  tone: 'default' | 'danger';
  blocked: boolean;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
}) {
  return (
    <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <AlertDialogCancel asChild>
        <Button variant="secondary" className="h-10 max-lg:h-11" disabled={loading}>
          {cancelLabel}
        </Button>
      </AlertDialogCancel>
      <AlertDialogAction asChild>
        <Button
          variant={tone === 'danger' ? 'danger' : 'primary'}
          className="h-10 max-lg:h-11"
          onClick={(event) => {
            event.preventDefault();
            onConfirm();
          }}
          disabled={blocked || loading}
          loading={loading}
          title={blocked ? '请先勾选确认项' : undefined}
        >
          {loading ? '处理中…' : confirmLabel}
        </Button>
      </AlertDialogAction>
    </div>
  );
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'default',
  requireCheckbox,
  loading,
  error,
  onConfirm,
  children,
}: ConfirmDialogProps) {
  const [checked, setChecked] = React.useState(false);
  React.useEffect(() => {
    if (open) setChecked(false);
  }, [open]);
  const blocked = Boolean(requireCheckbox) && !checked;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
        {children}
        {requireCheckbox
          ? renderRequireCheckbox({ label: requireCheckbox, checked, onCheckedChange: setChecked })
          : null}
        {error ? (
          <p
            role="alert"
            className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
          >
            {error}
          </p>
        ) : null}
        {renderDialogActions({
          loading,
          tone,
          blocked,
          confirmLabel,
          cancelLabel,
          onConfirm,
        })}
      </AlertDialogContent>
    </AlertDialog>
  );
}
