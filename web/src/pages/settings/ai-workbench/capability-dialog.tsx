/**
 * 能力编辑弹窗（批次 4，02-ui §8.4 + S3）：可用角色多选、启用开关、描述覆盖
 * （高级段）；写/删除类至少一个角色才能启用；保存失败在弹窗内提示。
 * 拆分自 capability-panel.tsx（批次 4 收尾，只挪结构，不改文案与 testid）。
 */
import * as React from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import { CapabilityResidueList } from './capability-residue-list';
import type { CapabilityRow, RoleRow } from './capability-row';

/** 弹窗摘要：工具名 + 风险徽章 + 描述。 */
function CapabilityDialogSummary({ row }: { row: CapabilityRow }): React.ReactElement {
  return (
    <>
      <p className="mt-1 flex items-center gap-2">
        <code className="font-mono text-meta">{row.toolName}</code>
        <Badge tone={row.risk === 'delete' ? 'danger' : 'neutral'}>
          {row.risk === 'delete' ? '删除' : row.risk === 'write' ? '写' : '只读'}
        </Badge>
      </p>
      <p className="mt-1 line-clamp-2 text-meta text-muted">{row.description}</p>
    </>
  );
}

/** 只读列表工具（list_triggers / list_outputs）：R7 角色可见性语义提示（P1，A3）。 */
const READONLY_LIST_TOOLS = new Set(['list_triggers', 'list_outputs']);

/** 可用角色多选（仅启用角色；写/删除类至少一个角色）；残留名称可在下方移除。 */
function CapabilityRolesFieldset({
  roles,
  allRoleNames,
  selected,
  writeLike,
  roleHint,
  onChange,
}: {
  roles: RoleRow[];
  allRoleNames: ReadonlySet<string>;
  selected: string[];
  writeLike: boolean;
  roleHint: boolean;
  onChange(next: string[]): void;
}): React.ReactElement {
  const hintId = React.useId();
  const enabledNames = new Set(roles.map((role) => role.name));
  const residue = selected.filter((name) => !enabledNames.has(name));
  return (
    <fieldset className="mt-3" aria-describedby={roleHint ? hintId : undefined}>
      <legend className="text-sm font-medium">可用角色</legend>
      {roleHint ? (
        <p id={hintId} className="mt-1 text-meta text-muted">
          只读列表工具需角色工具策略包含该工具名才可达；未指定角色时对全部角色可见，建议启用时同时指定角色
        </p>
      ) : null}
      <div className="mt-1 grid gap-1">
        {roles.map((role) => (
          <label key={role.name} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={selected.includes(role.name)}
              onCheckedChange={(checked) => {
                onChange(
                  checked === true
                    ? [...selected, role.name]
                    : selected.filter((name) => name !== role.name),
                );
              }}
            />
            {role.name}
          </label>
        ))}
      </div>
      <CapabilityResidueList
        residue={residue}
        allRoleNames={allRoleNames}
        onRemove={(name) => onChange(selected.filter((item) => item !== name))}
      />
      {writeLike && selected.length === 0 ? (
        <p className="mt-1 text-meta text-danger">至少选择一个角色</p>
      ) : null}
    </fieldset>
  );
}

/** 启用开关：写/删除类未选角色时不可点。 */
function CapabilityEnabledCheckbox({
  enabled,
  enableDisabled,
  onChange,
}: {
  enabled: boolean;
  enableDisabled: boolean;
  onChange(next: boolean): void;
}): React.ReactElement {
  return (
    <>
      <label className="mt-3 flex items-center gap-2 text-sm" htmlFor="capability-enabled">
        <Checkbox
          id="capability-enabled"
          checked={enabled}
          aria-disabled={enableDisabled}
          onCheckedChange={(checked) => {
            if (enableDisabled) return;
            onChange(checked === true);
          }}
        />
        启用该能力
      </label>
      {enableDisabled ? <p className="mt-0.5 text-meta text-muted">先选择可用角色</p> : null}
    </>
  );
}

/** 高级段：描述覆盖（20 到 300 字，留空恢复默认）。 */
function CapabilityAdvancedSection({
  advanced,
  onToggleAdvanced,
  descriptionOverride,
  onDescriptionChange,
}: {
  advanced: boolean;
  onToggleAdvanced(): void;
  descriptionOverride: string;
  onDescriptionChange(value: string): void;
}): React.ReactElement {
  const lengthInvalid =
    descriptionOverride !== '' &&
    (descriptionOverride.length < 20 || descriptionOverride.length > 300);
  return (
    <>
      <button
        type="button"
        aria-expanded={advanced}
        onClick={onToggleAdvanced}
        className="mt-3 text-sm text-muted underline underline-offset-2"
      >
        高级
      </button>
      {advanced ? (
        <label className="mt-1 grid gap-1 text-sm">
          <span className="text-muted">
            描述覆盖（20 到 300 字，留空恢复默认；会进入模型上下文）
          </span>
          <textarea
            value={descriptionOverride}
            onChange={(event) => onDescriptionChange(event.target.value)}
            rows={3}
            maxLength={300}
            className="rounded-md border border-border bg-surface px-2 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-focus-ring"
          />
          {lengthInvalid ? (
            <span className="text-meta text-danger">长度须在 20 到 300 字之间</span>
          ) : null}
        </label>
      ) : null}
    </>
  );
}

export interface CapabilityEditDialogProps {
  row: CapabilityRow | null;
  roles: RoleRow[];
  onClose(): void;
  onSaved(): void;
}

/** 保存提交（失败在弹窗内提示）。 */
function useCapabilitySave(
  row: CapabilityRow,
  states: {
    selected: string[];
    enabled: boolean;
    descriptionOverride: string;
    onSaved(): void;
    onError(): void;
  },
): { savePending: boolean; save(): void } {
  const save = useMutation({
    retry: false,
    mutationFn: () =>
      aiWorkbenchApi.capabilityOverride(row.toolName, {
        enabled: states.enabled,
        roleVisibility: states.selected,
        ...(states.descriptionOverride !== ''
          ? { descriptionOverride: states.descriptionOverride }
          : {}),
      }),
    onSuccess: states.onSaved,
    onError: states.onError,
  });
  return { savePending: save.isPending, save: () => save.mutate() };
}

/** 弹窗页脚：错误提示 + 取消/保存。 */
function CapabilityDialogFooter({
  error,
  onClose,
  savePending,
  onSave,
}: {
  error: string | null;
  onClose(): void;
  savePending: boolean;
  onSave(): void;
}): React.ReactElement {
  return (
    <>
      {error !== null ? (
        <p role="alert" className="mt-2 text-meta text-danger">
          {error}
        </p>
      ) : null}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          取消
        </Button>
        <Button onClick={onSave} disabled={savePending} data-testid="capability-dialog-save">
          保存
        </Button>
      </div>
    </>
  );
}

/** 弹窗表单区：角色多选、启用开关、高级段（描述覆盖）。 */
function CapabilityEditDialogFields({
  roles,
  allRoleNames,
  selected,
  enabled,
  advanced,
  descriptionOverride,
  writeLike,
  roleHint,
  onRolesChange,
  onEnabledChange,
  onToggleAdvanced,
  onDescriptionChange,
}: {
  roles: RoleRow[];
  allRoleNames: ReadonlySet<string>;
  selected: string[];
  enabled: boolean;
  advanced: boolean;
  descriptionOverride: string;
  writeLike: boolean;
  roleHint: boolean;
  onRolesChange(next: string[]): void;
  onEnabledChange(next: boolean): void;
  onToggleAdvanced(): void;
  onDescriptionChange(value: string): void;
}): React.ReactElement {
  const enableDisabled = writeLike && selected.length === 0;
  return (
    <>
      <CapabilityRolesFieldset
        roles={roles}
        allRoleNames={allRoleNames}
        selected={selected}
        writeLike={writeLike}
        roleHint={roleHint}
        onChange={onRolesChange}
      />
      <CapabilityEnabledCheckbox
        enabled={enabled}
        enableDisabled={enableDisabled}
        onChange={onEnabledChange}
      />
      <CapabilityAdvancedSection
        advanced={advanced}
        onToggleAdvanced={onToggleAdvanced}
        descriptionOverride={descriptionOverride}
        onDescriptionChange={onDescriptionChange}
      />
    </>
  );
}

/** 复选框只列启用角色（按名称排序）；全部角色名用于残留行「停用 / 不存在」判定。 */
function roleOptionsOf(roles: RoleRow[]): { enabledRoles: RoleRow[]; allRoleNames: Set<string> } {
  const enabledRoles = roles
    .filter((role) => role.enabled === true)
    .sort((a, b) => a.name.localeCompare(b.name));
  return { enabledRoles, allRoleNames: new Set(roles.map((role) => role.name)) };
}

/** 弹窗内容（row 非空时挂载；关闭即卸载，重开时按原效果回填）。 */
function CapabilityEditDialogContent({
  row,
  roles,
  onClose,
  onSaved,
}: {
  row: CapabilityRow;
  roles: RoleRow[];
  onClose(): void;
  onSaved(): void;
}): React.ReactElement {
  const [selected, setSelected] = React.useState<string[]>([]);
  const [enabled, setEnabled] = React.useState(false);
  const [descriptionOverride, setDescriptionOverride] = React.useState('');
  const [advanced, setAdvanced] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    setSelected(row.roleVisibility);
    setEnabled(row.enabled);
    setDescriptionOverride(row.descriptionOverride ?? '');
    setAdvanced(row.descriptionOverride !== null);
    setError(null);
  }, [row]);
  const writeLike = row.risk !== 'read';
  const roleHint = row.risk === 'read' && READONLY_LIST_TOOLS.has(row.toolName);
  const { enabledRoles, allRoleNames } = React.useMemo(() => roleOptionsOf(roles), [roles]);
  const save = useCapabilitySave(row, {
    selected,
    enabled,
    descriptionOverride,
    onSaved,
    onError: () => setError('保存失败，请检查后重试'),
  });
  return (
    <>
      <CapabilityDialogSummary row={row} />
      <CapabilityEditDialogFields
        roles={enabledRoles}
        allRoleNames={allRoleNames}
        selected={selected}
        enabled={enabled}
        advanced={advanced}
        descriptionOverride={descriptionOverride}
        writeLike={writeLike}
        roleHint={roleHint}
        onRolesChange={setSelected}
        onEnabledChange={setEnabled}
        onToggleAdvanced={() => setAdvanced((previous) => !previous)}
        onDescriptionChange={setDescriptionOverride}
      />
      <CapabilityDialogFooter
        error={error}
        onClose={onClose}
        savePending={save.savePending}
        onSave={save.save}
      />
    </>
  );
}

export function CapabilityEditDialog({
  row,
  roles,
  onClose,
  onSaved,
}: CapabilityEditDialogProps): React.ReactElement {
  return (
    <DialogPrimitive.Root
      open={row !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="sd-dialog-overlay fixed inset-0 z-[var(--z-backdrop)] bg-overlay" />
        <DialogPrimitive.Content
          className="fixed left-1/2 top-1/2 z-[var(--z-dialog)] max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] max-w-[480px] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border-strong bg-surface-raised p-5 text-text shadow-modal"
          data-testid="capability-dialog"
        >
          <DialogPrimitive.Title className="text-base font-semibold">
            能力设置
          </DialogPrimitive.Title>
          {row !== null ? (
            <CapabilityEditDialogContent
              row={row}
              roles={roles}
              onClose={onClose}
              onSaved={onSaved}
            />
          ) : null}
          <DialogPrimitive.Close
            aria-label="关闭"
            className="absolute right-3 top-3 inline-flex size-9 items-center justify-center rounded-sm text-muted hover:bg-surface-hover"
          >
            <X aria-hidden className="size-4" />
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
