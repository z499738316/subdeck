import { Checkbox } from '@/components/ui/checkbox';
import { NativeSelect } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { MonitorItem } from '../monitor-types';
import { monitorOptionLabel, type MaintenanceScope, type ScopeDraft } from './status-events-model';

const SCOPE_OPTIONS: { value: MaintenanceScope; label: string }[] = [
  { value: 'all', label: '全部服务' },
  { value: 'monitors', label: '指定服务' },
  { value: 'group', label: '分组' },
];

function ScopeSelector({
  scope,
  onChange,
}: {
  scope: ScopeDraft;
  onChange: (scope: ScopeDraft) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="影响范围"
      className="grid grid-cols-1 gap-2 min-[720px]:grid-cols-3"
    >
      {SCOPE_OPTIONS.map((option) => {
        const checked = scope.scopeType === option.value;
        return (
          <label
            key={option.value}
            className={cn(
              'flex min-h-11 cursor-pointer items-center gap-2 rounded-sm border px-3 py-2 text-meta',
              checked
                ? 'border-accent bg-accent-soft text-text'
                : 'border-border-control bg-surface-sunken text-text-soft',
            )}
          >
            <input
              type="radio"
              name="scope-type"
              value={option.value}
              checked={checked}
              onChange={() => onChange({ ...scope, scopeType: option.value })}
              className="sr-only"
            />
            {option.label}
          </label>
        );
      })}
    </div>
  );
}

function MonitorChecklist({
  scope,
  monitors,
  onChange,
}: {
  scope: ScopeDraft;
  monitors: MonitorItem[];
  onChange: (scope: ScopeDraft) => void;
}) {
  const toggle = (id: number, checked: boolean) => {
    const next = checked
      ? [...new Set([...scope.scopeMonitorIds, id])]
      : scope.scopeMonitorIds.filter((item) => item !== id);
    onChange({ ...scope, scopeMonitorIds: next });
  };
  return (
    <div className="max-h-60 overflow-auto rounded-sm border border-border-soft">
      {monitors.length === 0 ? (
        <p className="px-3 py-2 text-meta text-muted">暂无监控项</p>
      ) : (
        monitors.map((monitor) => (
          <label
            key={monitor.id}
            className="flex min-h-11 cursor-pointer items-center gap-2 px-3 py-2 text-meta text-text hover:bg-surface-hover"
            title={monitorOptionLabel(monitor)}
          >
            <Checkbox
              checked={scope.scopeMonitorIds.includes(monitor.id)}
              onCheckedChange={(next) => toggle(monitor.id, next === true)}
            />
            <span className="truncate">{monitorOptionLabel(monitor)}</span>
          </label>
        ))
      )}
    </div>
  );
}

function GroupSelect({
  scope,
  groups,
  onChange,
}: {
  scope: ScopeDraft;
  groups: string[];
  onChange: (scope: ScopeDraft) => void;
}) {
  const missingGroup = scope.scopeGroup !== '' && !groups.includes(scope.scopeGroup);
  return (
    <NativeSelect
      aria-label="分组"
      value={scope.scopeGroup}
      onChange={(event) => onChange({ ...scope, scopeGroup: event.target.value })}
      data-testid="field-scope-group"
    >
      <option value="">请选择分组</option>
      {missingGroup ? (
        <option value={scope.scopeGroup} disabled>
          {scope.scopeGroup}
        </option>
      ) : null}
      {groups.map((group) => (
        <option key={group} value={group}>
          {group}
        </option>
      ))}
    </NativeSelect>
  );
}

function ScopeNotice({ children }: { children: string }) {
  return (
    <p
      role="status"
      className="rounded-sm border border-warn/40 bg-warn-soft px-3 py-2 text-meta text-warn"
    >
      {children}
    </p>
  );
}

export function StatusScopeFields({
  scope,
  monitors,
  groups,
  error,
  missingCount = 0,
  retainedCount = 0,
  persistedUnavailable = false,
  onChange,
}: {
  scope: ScopeDraft;
  monitors: MonitorItem[];
  groups: string[];
  error?: string | null;
  missingCount?: number;
  retainedCount?: number;
  persistedUnavailable?: boolean;
  onChange: (scope: ScopeDraft) => void;
}) {
  const partialMissing = scope.scopeType === 'monitors' && missingCount > 0 && retainedCount > 0;
  const allMissing =
    scope.scopeType === 'monitors' &&
    scope.scopeMonitorIds.length === 0 &&
    ((missingCount > 0 && retainedCount === 0) || persistedUnavailable);
  const groupMissing =
    scope.scopeType === 'group' && scope.scopeGroup !== '' && !groups.includes(scope.scopeGroup);
  return (
    <div className="flex flex-col gap-2">
      <span className="text-label font-medium text-text-soft">影响范围</span>
      <ScopeSelector scope={scope} onChange={onChange} />
      {scope.scopeType === 'monitors' ? (
        <MonitorChecklist scope={scope} monitors={monitors} onChange={onChange} />
      ) : null}
      {scope.scopeType === 'group' ? (
        <GroupSelect scope={scope} groups={groups} onChange={onChange} />
      ) : null}
      {partialMissing ? (
        <ScopeNotice>{`${missingCount} 个原关联监控不存在，保存时移除。`}</ScopeNotice>
      ) : null}
      {allMissing ? (
        <ScopeNotice>
          原关联监控全部不存在，范围不可用；可重选现有监控恢复，其他字段仍可保存。
        </ScopeNotice>
      ) : null}
      {groupMissing ? <ScopeNotice>原分组不存在，请重新选择。</ScopeNotice> : null}
      {error ? (
        <p role="alert" className="text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
