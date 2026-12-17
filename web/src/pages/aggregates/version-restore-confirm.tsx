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
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { VersionMeta } from './version-model';

const RESTORE_CHECKBOX_LABEL = '我了解当前配置会被版本内容覆盖';

export interface RestoreConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  version: VersionMeta | null;
  currentVersionNo: number | null;
  draftDirty?: boolean;
  busy: boolean;
  revisionLoading: boolean;
  revisionReady: boolean;
  error: string | null;
  onConfirm: () => void;
}

function restoreDescriptionLines(
  versionNo: number,
  currentVersionNo: number | null,
  draftDirty?: boolean,
): string[] {
  const first =
    currentVersionNo !== null
      ? `当前版本 v${currentVersionNo} 会替换为 v${versionNo} 的内容，并记录为新的恢复版本（历史版本保留）。`
      : `当前配置会替换为 v${versionNo} 的内容，并记录为新的恢复版本（历史版本保留）。`;
  const lines = [
    first,
    '名称、公开路径、启停、到期、隐藏、访问密钥、链接 Token、预算与 MCP 成员凭据保持当前值。',
  ];
  if (draftDirty) lines.push('编辑器里未保存的修改会丢失。');
  return lines;
}

function RestoreCheckbox({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5">
      <Checkbox
        id="restore-version-checkbox"
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onChange(value === true)}
      />
      <Label
        htmlFor="restore-version-checkbox"
        className="flex min-h-6 flex-1 cursor-pointer items-center text-body leading-snug text-text-soft"
      >
        {RESTORE_CHECKBOX_LABEL}
      </Label>
    </div>
  );
}

function RestoreActions({
  busy,
  blocked,
  revisionReady,
  revisionLoading,
  cancelRef,
  onCancel,
  onConfirm,
}: {
  busy: boolean;
  blocked: boolean;
  revisionReady: boolean;
  revisionLoading: boolean;
  cancelRef: React.RefObject<HTMLButtonElement | null>;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const disabled = blocked || busy || !revisionReady;
  const title = blocked
    ? '请先勾选确认项'
    : !revisionReady
      ? revisionLoading
        ? '正在读取当前修订'
        : '当前修订未知'
      : undefined;
  return (
    <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <AlertDialogCancel asChild>
        <Button
          ref={cancelRef}
          variant="secondary"
          className="h-10 max-lg:h-11"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </Button>
      </AlertDialogCancel>
      <AlertDialogAction asChild>
        <Button
          variant="danger"
          className="h-10 max-lg:h-11"
          disabled={disabled}
          loading={busy}
          loadingLabel="恢复中…"
          title={title}
          onClick={(event) => {
            event.preventDefault();
            if (!disabled) onConfirm();
          }}
        >
          恢复此版本
        </Button>
      </AlertDialogAction>
    </div>
  );
}

function RestoreDescription({
  versionNo,
  currentVersionNo,
  draftDirty,
}: {
  versionNo: number;
  currentVersionNo: number | null;
  draftDirty?: boolean;
}) {
  const lines = restoreDescriptionLines(versionNo, currentVersionNo, draftDirty);
  return (
    <AlertDialogDescription className="flex flex-col gap-1 text-sm text-muted">
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </AlertDialogDescription>
  );
}

function RestoreRevisionStatus({
  revisionLoading,
  revisionReady,
}: {
  revisionLoading: boolean;
  revisionReady: boolean;
}) {
  if (revisionLoading) {
    return (
      <p role="status" className="text-meta text-warn">
        正在读取当前修订
      </p>
    );
  }
  if (revisionReady) return null;
  return <p className="text-meta text-muted">当前修订未知，暂时无法恢复。</p>;
}

export function RestoreConfirmDialog(props: RestoreConfirmDialogProps) {
  const { open, version, busy } = props;
  const [checked, setChecked] = React.useState(false);
  const cancelRef = React.useRef<HTMLButtonElement | null>(null);
  React.useEffect(() => {
    if (open) setChecked(false);
  }, [open, version?.id]);
  if (!version) return null;
  const versionNo = version.versionNo ?? 0;
  const blocked = !checked;
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) props.onOpenChange(next);
      }}
    >
      <AlertDialogContent
        aria-busy={busy || undefined}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}
      >
        <AlertDialogTitle>{`恢复 v${versionNo}？`}</AlertDialogTitle>
        <RestoreDescription
          versionNo={versionNo}
          currentVersionNo={props.currentVersionNo}
          draftDirty={props.draftDirty}
        />
        <RestoreRevisionStatus
          revisionLoading={props.revisionLoading}
          revisionReady={props.revisionReady}
        />
        <RestoreCheckbox checked={checked} disabled={busy} onChange={setChecked} />
        {props.error ? (
          <p
            role="alert"
            className="break-words rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
          >
            {props.error}
          </p>
        ) : null}
        <RestoreActions
          busy={busy}
          blocked={blocked}
          revisionReady={props.revisionReady}
          revisionLoading={props.revisionLoading}
          cancelRef={cancelRef}
          onCancel={() => props.onOpenChange(false)}
          onConfirm={props.onConfirm}
        />
      </AlertDialogContent>
    </AlertDialog>
  );
}

export interface ConflictDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  refreshing: boolean;
  onRefresh: () => void;
}

export function ConflictDialog({ open, onOpenChange, refreshing, onRefresh }: ConflictDialogProps) {
  if (!open) return null;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!refreshing) onOpenChange(next);
      }}
      title="配置在其他页面有更新"
      description="版本列表会刷新；请重新确认后再恢复。"
      tone="default"
      cancelLabel="关闭"
      confirmLabel="刷新版本"
      loading={refreshing}
      onConfirm={onRefresh}
    />
  );
}
