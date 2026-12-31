/**
 * 角色列表（Phase 4 批 5，02-ui §3.1.1 / §4.1 / §5.1 / §5.3）：三态与行级启停、
 * 停用确认（值班诊断员 / 通用助手按角色拆分）、删除确认；内置角色无删除入口。
 */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { InlineError } from '@/components/common/inline-error';
import { Button } from '@/components/ui/button';
import { aiWorkbenchConfigApi } from '@/lib/api/ai-workbench';
import type { AiWorkbenchFeedbackSummary, AiWorkbenchRoleItem } from '@/lib/contracts/generated';
import { RoleConfirmDialog, disableConfirmContent } from './role-confirm-dialog';
import {
  ROLE_QUERY_KEY,
  useDeleteConfirm,
  useRoleCacheUpdate,
  useRowToggle,
  useToggleConfirm,
} from './role-list-hooks';
import { RoleRowView, type RoleCounts } from './role-row';

export interface RoleListProps {
  byRole: AiWorkbenchFeedbackSummary['byRole'] | undefined;
  onEdit(role: AiWorkbenchRoleItem): void;
  onViewDown(role: AiWorkbenchRoleItem): void;
  onResult(message: string): void;
}

function roleCountsOf(
  byRole: AiWorkbenchFeedbackSummary['byRole'] | undefined,
  roleId: number,
): RoleCounts | null {
  if (byRole === undefined) return null;
  const entry = byRole.find((item) => item.agentId === roleId);
  return entry ? { up: entry.up, down: entry.down } : { up: 0, down: 0 };
}

function RoleListSkeleton(): React.ReactElement {
  return (
    <div role="status" aria-busy="true" className="mt-3 space-y-2">
      <div className="sd-skeleton h-14 w-full" />
      <div className="sd-skeleton h-14 w-full" />
      <div className="sd-skeleton h-14 w-full" />
    </div>
  );
}

function RoleListEmpty({ onRetry }: { onRetry(): void }): React.ReactElement {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <p className="text-meta text-muted">角色列表为空</p>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}

function RoleListView({
  isLoading,
  isError,
  retry,
  roles,
  byRole,
  pending,
  rowErrors,
  onToggle,
  onEdit,
  onViewDown,
  onDelete,
}: {
  isLoading: boolean;
  isError: boolean;
  retry(): void;
  roles: AiWorkbenchRoleItem[];
  byRole: AiWorkbenchFeedbackSummary['byRole'] | undefined;
  pending: Set<number>;
  rowErrors: Record<number, string>;
  onToggle(role: AiWorkbenchRoleItem, next: boolean): void;
  onEdit(role: AiWorkbenchRoleItem): void;
  onViewDown(role: AiWorkbenchRoleItem): void;
  onDelete(role: AiWorkbenchRoleItem): void;
}): React.ReactElement {
  if (isLoading) return <RoleListSkeleton />;
  if (isError) {
    return (
      <div className="mt-3">
        <InlineError message="角色列表读取失败" onRetry={retry} testId="roles-error" />
      </div>
    );
  }
  if (roles.length === 0) return <RoleListEmpty onRetry={retry} />;
  const hasCustom = roles.some((role) => !role.builtin);
  return (
    <>
      <ul className="mt-3 space-y-2" data-testid="role-list">
        {roles.map((role) => (
          <RoleRowView
            key={role.id}
            role={role}
            counts={roleCountsOf(byRole, role.id)}
            pending={pending.has(role.id)}
            error={rowErrors[role.id] ?? null}
            onToggle={onToggle}
            onViewDown={onViewDown}
            onEdit={onEdit}
            onDelete={onDelete}
          />
        ))}
      </ul>
      {hasCustom ? null : (
        <p className="mt-2 text-meta text-dim" data-testid="roles-custom-empty">
          还没有自定义角色
        </p>
      )}
    </>
  );
}

function RoleListDialogs({
  toggle,
  remove,
}: {
  toggle: ReturnType<typeof useToggleConfirm>;
  remove: ReturnType<typeof useDeleteConfirm>;
}): React.ReactElement {
  const confirmContent =
    toggle.target !== null ? disableConfirmContent(toggle.target.role.name) : null;
  return (
    <>
      <RoleConfirmDialog
        open={toggle.target !== null && confirmContent !== null}
        title={confirmContent?.title ?? ''}
        description={confirmContent?.description ?? ''}
        confirmLabel="停用"
        loadingLabel="停用"
        loading={toggle.loading}
        error={toggle.error}
        reloading={toggle.reloading}
        testId="role-toggle-confirm"
        onCancel={toggle.close}
        onConfirm={toggle.confirm}
        onReload={toggle.canReload ? toggle.reload : undefined}
      />
      <RoleConfirmDialog
        open={remove.target !== null}
        title={remove.target ? `删除角色「${remove.target.name}」？` : ''}
        description="删除后无法恢复；历史运行保留，但不再显示角色名。"
        confirmLabel="删除角色"
        loadingLabel="删除中"
        tone="danger"
        loading={remove.loading}
        error={remove.error}
        testId="role-delete-dialog"
        onCancel={remove.close}
        onConfirm={remove.confirm}
      />
    </>
  );
}

export function RoleList({
  byRole,
  onEdit,
  onViewDown,
  onResult,
}: RoleListProps): React.ReactElement {
  const rolesQuery = useQuery({
    queryKey: ROLE_QUERY_KEY,
    queryFn: () => aiWorkbenchConfigApi.roles(),
    retry: false,
  });
  const applyUpdated = useRoleCacheUpdate();
  const rowToggle = useRowToggle(applyUpdated);
  const toggleConfirm = useToggleConfirm(applyUpdated);
  const remove = useDeleteConfirm(onResult);
  const roles = React.useMemo(
    () => [...(rolesQuery.data?.data.roles ?? [])].sort((a, b) => a.id - b.id),
    [rolesQuery.data],
  );
  const handleToggle = (role: AiWorkbenchRoleItem, next: boolean): void => {
    if (rowToggle.pending.has(role.id) || toggleConfirm.loading) return;
    if (role.enabled && !next && disableConfirmContent(role.name) !== null) {
      toggleConfirm.open(role, next);
      return;
    }
    rowToggle.run(role, next);
  };
  return (
    <div>
      <RoleListView
        isLoading={rolesQuery.isLoading}
        isError={rolesQuery.isError}
        retry={() => void rolesQuery.refetch()}
        roles={roles}
        byRole={byRole}
        pending={rowToggle.pending}
        rowErrors={rowToggle.rowErrors}
        onToggle={handleToggle}
        onEdit={onEdit}
        onViewDown={onViewDown}
        onDelete={remove.open}
      />
      <RoleListDialogs toggle={toggleConfirm} remove={remove} />
    </div>
  );
}
