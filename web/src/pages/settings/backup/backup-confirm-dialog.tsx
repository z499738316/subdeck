import { useEffect, type ReactNode } from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { DangerousChange } from './backup-model';

const CREDENTIALS_ACK = '备份包含 secret.key 与密码哈希，我会妥善保管。';

function confirmTitle(changes: DangerousChange[]): string {
  return changes.length === 1 ? changes[0].title : '保存这些变更？';
}

function confirmDescription(changes: DangerousChange[]): ReactNode {
  if (changes.length === 1) return changes[0].text;
  if (changes.length > 3) {
    return (
      <>
        保存后将应用多项设置变更。
        <br />
        旧备份文件不会迁移或删除；已保存的远程凭据不会回显。
      </>
    );
  }
  return (
    <>
      保存后将应用以下变更：{changes.map((change) => change.summary).join('、')}。
      <br />
      旧备份文件不会迁移或删除；已保存的远程凭据不会回显。
    </>
  );
}

export function BackupConfirmDialog({
  open,
  changes,
  requireAck,
  loading,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  changes: DangerousChange[];
  requireAck: boolean;
  loading: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const dialog = document.querySelector('[role="alertdialog"]');
      const buttons = Array.from(dialog?.querySelectorAll('button') ?? []);
      buttons.find((button) => button.getAttribute('role') !== 'checkbox')?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={confirmTitle(changes)}
      description={confirmDescription(changes)}
      confirmLabel="确认保存"
      tone={changes.some((change) => change.tone === 'danger') ? 'danger' : 'default'}
      requireCheckbox={requireAck ? CREDENTIALS_ACK : undefined}
      loading={loading}
      onConfirm={onConfirm}
    />
  );
}
