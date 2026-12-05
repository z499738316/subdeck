import { useEffect, useRef, useState, type RefObject } from 'react';
import type { MonitorItem } from '../monitor-types';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/lib/errors';

function DeleteConfirmField({
  monitor,
  value,
  matched,
  error,
  inputRef,
  onChange,
}: {
  monitor: MonitorItem | null;
  value: string;
  matched: boolean;
  error: string | null;
  inputRef: RefObject<HTMLInputElement | null>;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="monitor-delete-confirm" className="text-label font-medium text-text-soft">
        输入监控名称确认
      </label>
      <Input
        id="monitor-delete-confirm"
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={monitor ? `输入 ${monitor.name}` : '输入监控名称'}
        data-testid="field-delete-confirm"
        aria-invalid={Boolean(value && !matched) || undefined}
      />
      <p className="text-hint text-dim">需与监控名称完全一致。</p>
      {error ? (
        <p role="alert" className="text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function DeleteDialogFooter({
  matched,
  deleting,
  onConfirm,
}: {
  matched: boolean;
  deleting: boolean;
  onConfirm: () => void;
}) {
  return (
    <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <AlertDialogCancel asChild>
        <Button variant="secondary" size="lg" disabled={deleting}>
          取消
        </Button>
      </AlertDialogCancel>
      <AlertDialogAction asChild>
        <Button
          variant="danger"
          size="lg"
          disabled={!matched || deleting}
          loading={deleting}
          onClick={(event) => {
            event.preventDefault();
            onConfirm();
          }}
          data-testid="action-confirm-delete"
        >
          删除监控
        </Button>
      </AlertDialogAction>
    </div>
  );
}

function useDeleteDialogState(
  monitor: MonitorItem | null,
  onConfirm: (name: string) => Promise<void>,
) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setValue('');
    setError(null);
    setDeleting(false);
  }, [monitor?.id]);

  const matched = Boolean(monitor) && value === monitor?.name;

  const confirm = async () => {
    if (!monitor || !matched || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await onConfirm(monitor.name);
    } catch (submitError) {
      setError(errorMessage(submitError));
      setDeleting(false);
    }
  };

  const handleChange = (next: string) => {
    setValue(next);
    setError(null);
  };

  return { value, error, deleting, inputRef, matched, confirm, handleChange };
}

/** 删除监控：输入名称完全匹配才启用（02-ui §6.11）。 */
export function ServiceDeleteDialog({
  monitor,
  onClose,
  onConfirm,
}: {
  monitor: MonitorItem | null;
  onClose: () => void;
  onConfirm: (name: string) => Promise<void>;
}) {
  const { value, error, deleting, inputRef, matched, confirm, handleChange } = useDeleteDialogState(
    monitor,
    onConfirm,
  );

  return (
    <AlertDialog
      open={Boolean(monitor)}
      onOpenChange={(open) => {
        if (!open && !deleting) onClose();
      }}
    >
      <AlertDialogContent
        data-testid="dialog-monitor-delete"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        <div className="flex flex-col gap-1">
          <AlertDialogTitle>删除监控？</AlertDialogTitle>
          <AlertDialogDescription>
            监控 {monitor?.name ?? ''}。将删除心跳、可用率与状态页条目，无法恢复。
          </AlertDialogDescription>
        </div>
        <DeleteConfirmField
          monitor={monitor}
          value={value}
          matched={matched}
          error={error}
          inputRef={inputRef}
          onChange={handleChange}
        />
        <DeleteDialogFooter
          matched={matched}
          deleting={deleting}
          onConfirm={() => void confirm()}
        />
      </AlertDialogContent>
    </AlertDialog>
  );
}
