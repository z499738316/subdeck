/**
 * 角色停用 / 删除确认弹窗（Phase 4 批 5，02-ui §5.1 / §5.3）：框内显示后端固定文案，
 * revision 冲突时提供「重新加载」；提交中保留 loadingLabel 并禁用取消。
 */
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

export interface RoleConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  loadingLabel: string;
  tone?: 'default' | 'danger';
  loading?: boolean;
  error?: string | null;
  reloading?: boolean;
  testId?: string;
  onCancel(): void;
  onConfirm(): void;
  onReload?(): void;
}

/** 停用「值班诊断员 / 通用助手」的确认文案（02-ui §5.1 按角色拆分；其它角色返回 null）。 */
export function disableConfirmContent(name: string): { title: string; description: string } | null {
  if (name === '值班诊断员') {
    return {
      title: `停用「${name}」？`,
      description: '未指定角色的事件触发器会跳过该角色，改用通用助手；在途运行不受影响。',
    };
  }
  if (name === '通用助手') {
    return {
      title: `停用「${name}」？`,
      description: '未指定角色的触发器将不再运行；在途运行不受影响。',
    };
  }
  return null;
}

function RoleConfirmActions({
  confirmLabel,
  loadingLabel,
  tone,
  loading,
  onConfirm,
}: {
  confirmLabel: string;
  loadingLabel: string;
  tone: 'default' | 'danger';
  loading: boolean;
  onConfirm(): void;
}): React.ReactElement {
  return (
    <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <AlertDialogCancel asChild>
        <Button variant="secondary" className="h-10 max-lg:h-11" disabled={loading}>
          取消
        </Button>
      </AlertDialogCancel>
      <AlertDialogAction asChild>
        <Button
          variant={tone === 'danger' ? 'danger' : 'primary'}
          className="h-10 max-lg:h-11"
          loading={loading}
          loadingLabel={loadingLabel}
          data-testid="role-confirm-accept"
          onClick={(event) => {
            event.preventDefault();
            if (!loading) onConfirm();
          }}
        >
          {confirmLabel}
        </Button>
      </AlertDialogAction>
    </div>
  );
}

function RoleConfirmError({
  error,
  reloading,
  onReload,
}: {
  error: string;
  reloading: boolean;
  onReload?: () => void;
}): React.ReactElement {
  return (
    <div
      role="alert"
      data-testid="role-confirm-error"
      className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger"
    >
      <p>{error}</p>
      {onReload ? (
        <Button
          variant="secondary"
          size="sm"
          className="mt-2"
          loading={reloading}
          loadingLabel="重新加载"
          data-testid="role-confirm-reload"
          onClick={onReload}
        >
          重新加载
        </Button>
      ) : null}
    </div>
  );
}

export function RoleConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  loadingLabel,
  tone = 'default',
  loading = false,
  error = null,
  reloading = false,
  testId = 'role-confirm-dialog',
  onCancel,
  onConfirm,
  onReload,
}: RoleConfirmDialogProps): React.ReactElement {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !loading) onCancel();
      }}
    >
      <AlertDialogContent data-testid={testId}>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
        {error ? (
          <RoleConfirmError error={error} reloading={reloading} onReload={onReload} />
        ) : null}
        <RoleConfirmActions
          confirmLabel={confirmLabel}
          loadingLabel={loadingLabel}
          tone={tone}
          loading={loading}
          onConfirm={onConfirm}
        />
      </AlertDialogContent>
    </AlertDialog>
  );
}
