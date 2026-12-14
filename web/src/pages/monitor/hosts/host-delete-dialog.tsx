import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import type { HostItem } from '../monitor-types';

function DeleteNameField({
  hostName,
  name,
  invalid,
  inputRef,
  onChange,
}: {
  hostName: string;
  name: string;
  invalid: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="host-delete-confirm" className="text-label text-text-soft">
        输入主机名确认
      </label>
      <Input
        id="host-delete-confirm"
        ref={inputRef}
        value={name}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={invalid || undefined}
        placeholder={hostName}
      />
      {invalid ? (
        <p role="alert" className="text-meta text-danger">
          名称不一致
        </p>
      ) : null}
    </div>
  );
}

function DeleteActions({
  match,
  loading,
  onConfirm,
}: {
  match: boolean;
  loading: boolean;
  onConfirm: () => void;
}) {
  return (
    <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <AlertDialogCancel asChild>
        <Button variant="secondary">取消</Button>
      </AlertDialogCancel>
      <AlertDialogAction asChild>
        <Button
          variant="danger"
          disabled={!match}
          loading={loading}
          loadingLabel="删除主机"
          onClick={onConfirm}
        >
          删除主机
        </Button>
      </AlertDialogAction>
    </div>
  );
}

/** 删除主机：输入名称完全匹配才启用「删除主机」；失败保留对话框 + role=alert。 */
export function HostDeleteDialog({
  host,
  open,
  loading,
  error,
  onOpenChange,
  onConfirm,
}: {
  host: HostItem | null;
  open: boolean;
  loading: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (confirmName: string) => void;
}) {
  const [name, setName] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setName('');
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open, host?.id]);

  const match = Boolean(host && name === host.name);
  const mismatch = Boolean(host && name && !match);

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="dialog-host-delete">
        <div className="flex flex-col gap-1.5 pr-6">
          <AlertDialogTitle>删除主机</AlertDialogTitle>
          <AlertDialogDescription>
            主机 {host?.name ?? '—'}。将删除
            token、历史采样与曲线，无法恢复；一次性短命令、安装脚本与离线包同时失效；远端采集器需先执行卸载命令（接入信息中可复制）。
          </AlertDialogDescription>
        </div>
        <DeleteNameField
          hostName={host?.name ?? ''}
          name={name}
          invalid={mismatch}
          inputRef={inputRef}
          onChange={setName}
        />
        {error ? (
          <p role="alert" className="text-meta text-danger">
            {error}
          </p>
        ) : null}
        <DeleteActions match={match} loading={loading} onConfirm={() => onConfirm(name)} />
      </AlertDialogContent>
    </AlertDialog>
  );
}
