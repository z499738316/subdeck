import * as React from 'react';
import { Input } from '@/components/ui/input';
import { TypeBadge } from '@/components/common/type-badge';
import { cn } from '@/lib/utils';
import {
  aiAggregateSummary,
  aiHealthText,
  aiTargetViewOf,
  aiTypeShort,
  resolveAiTargets,
  targetKeyOf,
  type AiTargetForm,
  type AiTargetResolution,
  type AiTargetView,
} from './ai-aggregate-model';
import type { Resource } from '@/lib/api-types';
import type { AggregateFormState } from './aggregate-model';
import { AiTargetRow, AI_TARGET_GRID_GROUPED, AI_TARGET_GRID_ORDERED } from './ai-target-row';
import type { AiTargetActions, AiTargetEntry, AiTargetGroup } from './ai-target-list';

export function pendingResolution(target: AiTargetForm): AiTargetResolution {
  return {
    target,
    resource: null,
    row: null,
    issue: null,
    enabled: false,
    hasKey: false,
    available: false,
  };
}

/** 资源未加载时目标只能「待校验」，不能伪造失效。 */
export function aiEditorResolutions(
  targets: AiTargetForm[],
  resources: Resource[] | null | undefined,
  known: boolean,
): AiTargetResolution[] {
  if (!known) return targets.map(pendingResolution);
  return resolveAiTargets(targets, resources);
}

/** 列表上方静态说明（非控件）：视图由模式派生后的唯一解释。 */
export function AiTargetModeNote({ mode }: { mode: AggregateFormState['aiMode'] }) {
  return (
    <p data-testid="ai-target-mode-note" className="text-hint text-dim">
      {mode === 'primary_backup'
        ? '按顺序：从上到下尝试，首个可用为主。'
        : '按对外名分组；组内按优先级、权重。'}
    </p>
  );
}

export function AiTargetColumnHeader({ mode }: { mode: AggregateFormState['aiMode'] }) {
  const ordered = aiTargetViewOf(mode) === 'ordered';
  return (
    <div
      aria-hidden
      data-testid="ai-target-column-header"
      data-mode={mode}
      className={cn(
        'hidden border-y border-border-soft bg-surface-sunken px-4 py-1.5 text-meta text-muted xl:grid xl:items-center xl:gap-x-3',
        ordered ? AI_TARGET_GRID_ORDERED : AI_TARGET_GRID_GROUPED,
      )}
    >
      <span>#</span>
      <span>目标</span>
      <span>类型</span>
      {ordered ? null : (
        <>
          <span className="text-center">优先级</span>
          <span className="text-center">权重</span>
        </>
      )}
      <span>状态</span>
      <span className="text-right">操作</span>
    </div>
  );
}

function groupHealthTone(available: number, total: number): string {
  if (!total) return 'text-muted';
  if (available === 0) return 'text-danger';
  return available < total ? 'text-warn' : 'text-success';
}

function AiTargetGroupHeader({
  label,
  types,
  entries,
  invalid,
  known = true,
}: {
  label: string;
  types: string[];
  entries: AiTargetEntry[];
  invalid?: boolean;
  known?: boolean;
}) {
  const summary = aiAggregateSummary(entries.map((entry) => entry.resolution));
  if (invalid) {
    return (
      <div className="flex min-h-12 flex-wrap items-center gap-2 border-y border-border-soft border-l-2 border-l-danger bg-surface-sunken px-3 py-1.5">
        <span className="font-mono text-body font-semibold text-danger">需要处理</span>
        <span className="text-meta text-danger">{entries.length} 个目标需处理</span>
      </div>
    );
  }
  return (
    <div className="flex min-h-12 flex-wrap items-center gap-2 border-y border-border-soft bg-surface-sunken px-3 py-1.5">
      <span className="min-w-0 truncate font-mono text-body font-semibold text-text" title={label}>
        {label}
      </span>
      {types.length === 1 ? (
        <TypeBadge code={types[0]} label={aiTypeShort(types[0])} />
      ) : (
        <span className="text-meta text-muted">多类型</span>
      )}
      <span className="font-mono text-meta text-muted num">{entries.length} 个目标</span>
      <span
        className={cn(
          'text-meta',
          known ? groupHealthTone(summary.available, summary.targets) : 'text-muted',
        )}
      >
        健康 {known ? aiHealthText(summary) : '—'}
      </span>
    </div>
  );
}

function RowList({
  entries,
  groupKey,
  mode,
  showErrors,
  duplicates,
  actions,
  total,
}: {
  entries: AiTargetEntry[];
  groupKey: string;
  mode: AggregateFormState['aiMode'];
  showErrors: boolean;
  duplicates: Set<string>;
  actions: AiTargetActions;
  total: number;
}) {
  return (
    <ul>
      {entries.map((entry) => {
        const key = targetKeyOf(entry.resolution.target);
        const duplicate = duplicates.has(key);
        return (
          <AiTargetRow
            key={`${groupKey}-${key}`}
            resolution={entry.resolution}
            index={entry.index}
            groupKey={groupKey}
            mode={mode}
            duplicate={duplicate}
            showErrors={showErrors}
            first={entry.index === 0}
            last={entry.index === total - 1}
            onPriority={(value) => actions.update(entry.index, { priority: value })}
            onWeight={(value) => actions.update(entry.index, { weight: value })}
            onCommit={() => actions.commit(duplicate)}
            onMove={(offset) => actions.move(entry.index, offset)}
            onRemove={() => actions.remove(entry.index)}
          />
        );
      })}
    </ul>
  );
}

function AiTargetListShell({
  mode,
  children,
}: {
  mode: AggregateFormState['aiMode'];
  children: React.ReactNode;
}) {
  return (
    <div
      data-testid="ai-target-list"
      data-view={aiTargetViewOf(mode)}
      data-mode={mode}
      className="overflow-hidden rounded-md border border-border-soft bg-surface"
    >
      <AiTargetColumnHeader mode={mode} />
      {children}
    </div>
  );
}

interface ViewProps {
  mode: AggregateFormState['aiMode'];
  showErrors: boolean;
  duplicates: Set<string>;
  actions: AiTargetActions;
  /** targets[] 总数：首末禁用按真实下标，而不是搜索后的可见位置。 */
  total: number;
}

function InvalidSection({
  entries,
  viewProps,
}: {
  entries: AiTargetEntry[];
  viewProps: ViewProps;
}) {
  if (!entries.length) return null;
  return (
    <section data-testid="ai-target-invalid-group">
      <AiTargetGroupHeader label="需要处理" types={[]} entries={entries} invalid />
      <RowList entries={entries} groupKey="needs-action" {...viewProps} />
    </section>
  );
}

function MappingSection({
  group,
  viewProps,
  known,
}: {
  group: AiTargetGroup;
  viewProps: ViewProps;
  known: boolean;
}) {
  return (
    <section data-testid={`ai-target-group-${group.mapping}`}>
      <AiTargetGroupHeader
        label={group.mapping}
        types={group.types}
        entries={group.entries}
        known={known}
      />
      <RowList entries={group.entries} groupKey={group.mapping} {...viewProps} />
    </section>
  );
}

export function AiTargetGroupedView({
  groups,
  invalid,
  mode,
  showErrors,
  duplicates,
  actions,
  known,
  total,
}: ViewProps & { groups: AiTargetGroup[]; invalid: AiTargetEntry[]; known: boolean }) {
  const viewProps = { mode, showErrors, duplicates, actions, total };
  return (
    <AiTargetListShell mode={mode}>
      <InvalidSection entries={invalid} viewProps={viewProps} />
      {groups.map((group) => (
        <MappingSection key={group.mapping} group={group} viewProps={viewProps} known={known} />
      ))}
    </AiTargetListShell>
  );
}

export function AiTargetOrderedView({
  entries,
  ...viewProps
}: ViewProps & { entries: AiTargetEntry[] }) {
  return (
    <AiTargetListShell mode={viewProps.mode}>
      <RowList entries={entries} groupKey="ordered" {...viewProps} />
    </AiTargetListShell>
  );
}

export function AiTargetListToolbar({
  search,
  visibleCount,
  totalCount,
  health,
  onSearch,
}: {
  search: string;
  visibleCount: number;
  totalCount: number;
  health: string;
  onSearch: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2 md:flex-row md:items-center md:gap-3">
      <Input
        data-testid="ai-target-search"
        aria-label="搜索目标"
        placeholder="搜索对外名、资源或上游模型"
        className="w-full md:max-w-[360px]"
        value={search}
        onChange={(event) => onSearch(event.target.value)}
      />
      <div className="flex shrink-0 items-center gap-3 md:ml-auto">
        <span className="font-mono text-meta text-muted num">
          {visibleCount} / {totalCount}
        </span>
        <span className="text-meta text-muted">健康 {health}</span>
      </div>
    </div>
  );
}

export type { AiTargetView };
