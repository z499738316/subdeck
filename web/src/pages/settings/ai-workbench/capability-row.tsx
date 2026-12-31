/**
 * 写能力行与筛选片（批次 4，02-ui §8.4）：工具名/描述、风险徽章、启用状态与开关、
 * 可用角色徽章与编辑入口；写/删除类未指定角色时开关不可点；写/只读筛选按钮组。
 * 拆分自 capability-panel.tsx（批次 4 收尾，只挪结构，不改文案与 testid）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CapabilityConfirmDialog, type CapabilityConfirmKind } from './capability-confirm-dialog';
import type { AiWorkbenchRoleItem } from '@/lib/contracts/generated';

export interface CapabilityRow {
  toolName: string;
  description: string;
  risk: 'read' | 'write' | 'delete';
  elevated: boolean;
  enabled: boolean;
  stale: boolean;
  roleVisibility: string[];
  descriptionOverride: string | null;
}

/** 角色条目取契约生成物（含 enabled 等字段）；能力弹窗按 enabled 过滤复选框。 */
export type RoleRow = AiWorkbenchRoleItem;

export type CapabilityFilter = 'write' | 'read';

export interface CapabilityToggleApi {
  mutate(input: { row: CapabilityRow; enabled: boolean; roleVisibility: string[] }): void;
}

/** 面板头：标题、说明与筛选按钮组。 */
export function CapabilityPanelHead({
  filter,
  writeCount,
  readCount,
  onChange,
}: {
  filter: CapabilityFilter;
  writeCount: number;
  readCount: number;
  onChange(filter: CapabilityFilter): void;
}): React.ReactElement {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3
          tabIndex={-1}
          className="text-base font-semibold focus-visible:outline-2 focus-visible:outline-focus-ring"
        >
          写能力开关
        </h3>
        <p className="mt-0.5 text-meta text-muted">写与删除类默认停用；启用前先指定可用角色</p>
      </div>
      <CapabilityFilterButtons
        filter={filter}
        writeCount={writeCount}
        readCount={readCount}
        onChange={onChange}
      />
    </div>
  );
}

/** 筛选按钮组：写与删除 N / 只读 N（aria-pressed）。 */
export function CapabilityFilterButtons({
  filter,
  writeCount,
  readCount,
  onChange,
}: {
  filter: CapabilityFilter;
  writeCount: number;
  readCount: number;
  onChange(filter: CapabilityFilter): void;
}): React.ReactElement {
  return (
    <div className="flex gap-1" role="group" aria-label="能力筛选">
      <Button
        variant={filter === 'write' ? 'secondary' : 'ghost'}
        size="sm"
        aria-pressed={filter === 'write'}
        onClick={() => onChange('write')}
        data-testid="caps-filter-write"
      >
        写与删除 {writeCount}
      </Button>
      <Button
        variant={filter === 'read' ? 'secondary' : 'ghost'}
        size="sm"
        aria-pressed={filter === 'read'}
        onClick={() => onChange('read')}
        data-testid="caps-filter-read"
      >
        只读 {readCount}
      </Button>
    </div>
  );
}

/** 行首列：工具名与描述（覆盖优先）。 */
function RowIdentity({ row }: { row: CapabilityRow }): React.ReactElement {
  return (
    <div className="min-w-0">
      <code className="font-mono text-meta">{row.toolName}</code>
      <p
        className="line-clamp-2 text-meta text-muted"
        title={row.descriptionOverride ?? row.description}
      >
        {row.descriptionOverride ?? row.description}
      </p>
    </div>
  );
}

/** 风险徽章列：删除/写/只读 + 高危。 */
function RowBadges({ row }: { row: CapabilityRow }): React.ReactElement {
  return (
    <div className="flex items-center gap-1">
      <Badge tone={row.risk === 'delete' ? 'danger' : 'neutral'}>
        {row.risk === 'delete' ? '删除' : row.risk === 'write' ? '写' : '只读'}
      </Badge>
      {row.elevated ? (
        <Badge tone="warn" outlined>
          高危
        </Badge>
      ) : null}
    </div>
  );
}

/**
 * 行内确认闸门（返工 M-6 + 取舍 9）：`reconfirm`（逾期重确认）与 `enable-risk`（标高危
 * 或删除类启用）都经警告框确认后才提交；普通启停与停用直接提交。
 */
function useRowConfirm(row: CapabilityRow, toggle: CapabilityToggleApi) {
  const [confirm, setConfirm] = React.useState<CapabilityConfirmKind | null>(null);
  const commit = (): void => {
    const kind = confirm;
    setConfirm(null);
    if (kind !== null) toggle.mutate({ row, enabled: true, roleVisibility: row.roleVisibility });
  };
  const requestToggle = (disabled: boolean): void => {
    if (disabled) return;
    if (!row.enabled && (row.elevated || row.risk === 'delete')) {
      setConfirm('enable-risk');
      return;
    }
    toggle.mutate({ row, enabled: !row.enabled, roleVisibility: row.roleVisibility });
  };
  return { confirm, setConfirm, commit, requestToggle };
}

/** 状态列：启用/停用文案、需重新确认提示与重确认入口、启用/停用开关。 */
function RowState({
  row,
  toggleDisabled,
  toggle,
}: {
  row: CapabilityRow;
  toggleDisabled: boolean;
  toggle: CapabilityToggleApi;
}): React.ReactElement {
  const gate = useRowConfirm(row, toggle);
  return (
    <div className="flex items-center gap-2">
      <span className={row.stale ? 'text-meta text-warn' : 'text-meta text-muted'}>
        {row.enabled ? '启用' : '停用'}
        {row.stale ? ' · 需重新确认' : ''}
      </span>
      {row.stale ? (
        <Button
          variant="link"
          size="sm"
          className="px-0"
          onClick={() => gate.setConfirm('reconfirm')}
          data-testid="capability-reconfirm"
        >
          重新确认
        </Button>
      ) : null}
      <Button
        variant={row.enabled ? 'secondary' : 'outline'}
        size="sm"
        aria-label={`${row.enabled ? '停用' : '启用'} ${row.toolName}`}
        aria-disabled={toggleDisabled}
        onClick={() => gate.requestToggle(toggleDisabled)}
        data-testid="capability-toggle"
      >
        {row.enabled ? '停用' : '启用'}
      </Button>
      <CapabilityConfirmDialog
        kind={gate.confirm}
        row={row}
        onCancel={() => gate.setConfirm(null)}
        onConfirm={gate.commit}
      />
    </div>
  );
}

/** 角色列：可用角色徽章（≤3 + 溢出计数）与编辑入口。 */
function RowRoles({
  row,
  onEdit,
}: {
  row: CapabilityRow;
  onEdit(row: CapabilityRow): void;
}): React.ReactElement {
  const rolesShown = row.roleVisibility.slice(0, 3);
  return (
    <div className="flex items-center gap-1">
      {row.roleVisibility.length === 0 ? (
        <span className="text-meta text-muted">未指定</span>
      ) : (
        <>
          {rolesShown.map((name) => (
            <span key={name} className="rounded-sm bg-surface-hover px-1.5 py-0.5 text-meta">
              {name}
            </span>
          ))}
          {row.roleVisibility.length > 3 ? (
            <span className="text-meta text-muted">+{row.roleVisibility.length - 3}</span>
          ) : null}
        </>
      )}
      <Button
        variant="ghost"
        size="sm"
        aria-label={`编辑 ${row.toolName} 的可用角色`}
        onClick={() => onEdit(row)}
        data-testid="capability-edit"
      >
        编辑
      </Button>
    </div>
  );
}

/** 列表三态：加载骨架 / 读取失败 / 行列表（编辑入口回传面板）。 */
export function CapabilityListState({
  isLoading,
  isError,
  rows,
  toggle,
  onEdit,
}: {
  isLoading: boolean;
  isError: boolean;
  rows: CapabilityRow[];
  toggle: CapabilityToggleApi;
  onEdit(row: CapabilityRow): void;
}): React.ReactElement {
  if (isLoading) {
    return (
      <div role="status" aria-busy="true" className="mt-3 space-y-2">
        <div className="sd-skeleton h-10 w-full" />
        <div className="sd-skeleton h-10 w-full" />
      </div>
    );
  }
  if (isError) {
    return (
      <p role="alert" className="mt-3 text-meta text-danger">
        能力列表读取失败
      </p>
    );
  }
  return (
    <ul className="mt-3 space-y-2" data-testid="capability-list">
      {rows.map((row) => (
        <CapabilityRowView key={row.toolName} row={row} toggle={toggle} onEdit={onEdit} />
      ))}
    </ul>
  );
}

export interface CapabilityRowViewProps {
  row: CapabilityRow;
  toggle: CapabilityToggleApi;
  onEdit(row: CapabilityRow): void;
}

/** 单行四列：身份、风险、状态开关、角色与编辑。 */
export function CapabilityRowView({
  row,
  toggle,
  onEdit,
}: CapabilityRowViewProps): React.ReactElement {
  const writeLike = row.risk !== 'read';
  const toggleDisabled = writeLike && row.roleVisibility.length === 0 && !row.enabled;
  return (
    <li
      className="grid gap-1 rounded-sm border border-border-soft p-2 md:grid-cols-[1fr_auto_auto_auto] md:items-center md:gap-3"
      data-testid="capability-row"
    >
      <RowIdentity row={row} />
      <RowBadges row={row} />
      <RowState row={row} toggleDisabled={toggleDisabled} toggle={toggle} />
      <RowRoles row={row} onEdit={onEdit} />
    </li>
  );
}
