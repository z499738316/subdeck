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
        {requireCheckbox ? (
          <div className="flex items-start gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5">
            <Checkbox
              id="confirm-checkbox"
              checked={checked}
              onCheckedChange={(value) => setChecked(value === true)}
            />
            <Label htmlFor="confirm-checkbox" className="text-body leading-snug text-text-soft">
              {requireCheckbox}
            </Label>
          </div>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger"
          >
            {error}
          </p>
        ) : null}
        <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <AlertDialogCancel asChild>
            <Button variant="secondary" autoFocus disabled={loading}>
              {cancelLabel}
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              variant={tone === 'danger' ? 'danger' : 'primary'}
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
      </AlertDialogContent>
    </AlertDialog>
  );
}
