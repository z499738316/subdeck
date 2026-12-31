/**
 * 角色列表单行（Phase 4 批 5，02-ui §3.1.1）：标识 + 启停 + 赞踩计数 + 操作四格；
 * 内置角色无删除按钮；摘要格式固定；行级错误通栏显示。
 */
import * as React from 'react';
import { ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { budgetSummaryOf } from '@/lib/ai-workbench-labels';
import type { AiWorkbenchRoleItem } from '@/lib/contracts/generated';

export interface RoleCounts {
  up: number;
  down: number;
}

export interface RoleRowViewProps {
  role: AiWorkbenchRoleItem;
  counts: RoleCounts | null;
  pending: boolean;
  error: string | null;
  onToggle(role: AiWorkbenchRoleItem, next: boolean): void;
  onViewDown(role: AiWorkbenchRoleItem): void;
  onEdit(role: AiWorkbenchRoleItem): void;
  onDelete(role: AiWorkbenchRoleItem): void;
}

/** 摘要：工具数 · 模型 · 预算（固定顺序）。 */
function roleSummaryText(role: AiWorkbenchRoleItem): string {
  const model =
    role.modelOverride !== null && role.modelOverride !== '' ? role.modelOverride : '用全局模型';
  return `${role.toolPolicy.length} 个工具 · ${model} · ${budgetSummaryOf(role.budgetPolicy)}`;
}

function RoleIdentity({ role }: { role: AiWorkbenchRoleItem }): React.ReactElement {
  const summary = roleSummaryText(role);
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate text-sm font-medium text-text" title={role.name}>
          {role.name}
        </span>
        <Badge tone={role.builtin ? 'neutral' : 'accent'}>{role.builtin ? '内置' : '自定义'}</Badge>
      </div>
      <p className="mt-0.5 line-clamp-2 text-meta text-muted" title={summary}>
        {summary}
      </p>
    </div>
  );
}

function RoleToggle({
  role,
  pending,
  onToggle,
}: {
  role: AiWorkbenchRoleItem;
  pending: boolean;
  onToggle(role: AiWorkbenchRoleItem, next: boolean): void;
}): React.ReactElement {
  return (
    <div className="flex items-center gap-2">
      <Switch
        aria-label={`启用「${role.name}」`}
        checked={role.enabled}
        disabled={pending}
        onCheckedChange={(checked) => onToggle(role, checked === true)}
        data-testid="role-enabled"
      />
      <span role="status" className="text-meta text-muted">
        {role.enabled ? '启用' : '停用'}
      </span>
    </div>
  );
}

function RoleCountsView({ counts }: { counts: RoleCounts | null }): React.ReactElement {
  const up = counts === null ? '—' : String(counts.up);
  const down = counts === null ? '—' : String(counts.down);
  return (
    <span
      aria-label={`赞 ${up}，踩 ${down}`}
      className="inline-flex items-center gap-1 text-meta text-muted tabular-nums"
    >
      <ThumbsUp aria-hidden className="size-3.5" />
      {up}
      <ThumbsDown aria-hidden className="size-3.5" />
      {down}
    </span>
  );
}

function RoleActions({
  role,
  pending,
  onViewDown,
  onEdit,
  onDelete,
}: {
  role: AiWorkbenchRoleItem;
  pending: boolean;
  onViewDown(role: AiWorkbenchRoleItem): void;
  onEdit(role: AiWorkbenchRoleItem): void;
  onDelete(role: AiWorkbenchRoleItem): void;
}): React.ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        variant="ghost"
        size="sm"
        aria-label={`查看差评「${role.name}」`}
        data-testid="role-feedback"
        onClick={() => onViewDown(role)}
      >
        查看差评
      </Button>
      <Button
        variant="secondary"
        size="sm"
        aria-label={`编辑角色「${role.name}」`}
        disabled={pending}
        data-testid="role-edit"
        onClick={() => onEdit(role)}
      >
        编辑
      </Button>
      {role.builtin ? null : (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`删除角色「${role.name}」`}
          disabled={pending}
          data-testid="role-delete"
          onClick={() => onDelete(role)}
        >
          <Trash2 aria-hidden className="size-4" />
        </Button>
      )}
    </div>
  );
}

export function RoleRowView({
  role,
  counts,
  pending,
  error,
  onToggle,
  onViewDown,
  onEdit,
  onDelete,
}: RoleRowViewProps): React.ReactElement {
  return (
    <li
      data-testid="role-row"
      data-role-id={role.id}
      aria-busy={pending || undefined}
      className="grid gap-3 rounded-sm border border-border-soft p-2 md:grid-cols-[minmax(0,1fr)_auto_auto_auto] md:items-center"
    >
      <RoleIdentity role={role} />
      <div className="flex flex-wrap items-center justify-between gap-2 md:contents">
        <RoleToggle role={role} pending={pending} onToggle={onToggle} />
        <RoleCountsView counts={counts} />
      </div>
      <RoleActions
        role={role}
        pending={pending}
        onViewDown={onViewDown}
        onEdit={onEdit}
        onDelete={onDelete}
      />
      {error !== null ? (
        <p
          role="alert"
          data-testid="role-row-error"
          className="text-meta text-danger md:col-span-4"
        >
          {error}
        </p>
      ) : null}
    </li>
  );
}
