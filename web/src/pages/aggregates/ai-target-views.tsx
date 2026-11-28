import * as React from 'react';
import { Input } from '@/components/ui/input';
import { TypeBadge } from '@/components/common/type-badge';
import { cn } from '@/lib/utils';
import {
  aiAggregateSummary,
  aiHealthText,
  aiTypeShort,
  resolveAiTargets,
  targetKeyOf,
  type AiTargetForm,
  type AiTargetResolution,
} from './ai-aggregate-model';
import type { Resource } from '@/lib/api-types';
import type { AggregateFormState } from './aggregate-model';
import { AiTargetRow } from './ai-target-row';
import { AiSegmented } from './ai-aggregate-fields';
import type { AiTargetActions, AiTargetEntry, AiTargetGroup, AiTargetView } from './ai-target-list';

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

export function AiTargetColumnHeader({ mode }: { mode: AggregateFormState['aiMode'] }) {
  return (
    <div
      aria-hidden
      className="hidden border-y border-border-soft bg-surface-sunken px-4 py-1.5 text-meta text-muted xl:grid xl:grid-cols-[40px_minmax(0,1fr)_90px_84px_84px_120px_auto] xl:items-center xl:gap-x-3"
    >
      <span>#</span>
      <span>目标</span>
      <span>类型</span>
      <span className="text-center">优先级</span>
      <span className="text-center">{mode === 'regular' ? '权重' : ''}</span>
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
  view,
  groupKey,
  mode,
  showErrors,
  duplicates,
  actions,
}: {
  entries: AiTargetEntry[];
  view: AiTargetView;
  groupKey: string;
  mode: AggregateFormState['aiMode'];
  showErrors: boolean;
  duplicates: Set<string>;
  actions: AiTargetActions;
}) {
  return (
    <ul>
      {entries.map((entry, position) => {
        const key = targetKeyOf(entry.resolution.target);
        const duplicate = duplicates.has(key);
        return (
          <AiTargetRow
            key={`${groupKey}-${key}`}
            resolution={entry.resolution}
            index={entry.index}
            groupKey={groupKey}
            view={view}
            mode={mode}
            duplicate={duplicate}
            showErrors={showErrors}
            first={position === 0}
            last={position === entries.length - 1}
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
      <RowList entries={entries} view="grouped" groupKey="needs-action" {...viewProps} />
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
      <RowList entries={group.entries} view="grouped" groupKey={group.mapping} {...viewProps} />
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
  onFocusOrdered,
  showOrderHint,
  known,
}: ViewProps & {
  groups: AiTargetGroup[];
  invalid: AiTargetEntry[];
  onFocusOrdered: () => void;
  showOrderHint: boolean;
  known: boolean;
}) {
  const viewProps = { mode, showErrors, duplicates, actions };
  return (
    <div className="flex flex-col gap-2">
      {showOrderHint ? (
        <div className="flex justify-end">
          <button
            type="button"
            className="text-meta text-muted underline-offset-2 hover:text-text hover:underline"
            onClick={onFocusOrdered}
          >
            顺序在「按顺序」视图调整
          </button>
        </div>
      ) : null}
      <AiTargetListShell mode={mode}>
        <InvalidSection entries={invalid} viewProps={viewProps} />
        {groups.map((group) => (
          <MappingSection key={group.mapping} group={group} viewProps={viewProps} known={known} />
        ))}
      </AiTargetListShell>
    </div>
  );
}

export function AiTargetOrderedView({
  entries,
  ...viewProps
}: ViewProps & { entries: AiTargetEntry[] }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-meta text-muted">顺序决定同优先级先后；不改优先级。</p>
      <AiTargetListShell mode={viewProps.mode}>
        <RowList entries={entries} view="ordered" groupKey="ordered" {...viewProps} />
      </AiTargetListShell>
    </div>
  );
}

export function AiTargetListToolbar({
  view,
  search,
  visibleCount,
  totalCount,
  health,
  onView,
  onSearch,
}: {
  view: AiTargetView;
  search: string;
  visibleCount: number;
  totalCount: number;
  health: string;
  onView: (view: AiTargetView) => void;
  onSearch: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
      <AiSegmented
        label="目标视图"
        value={view}
        testIdPrefix="ai-target-view"
        className="w-full xl:w-auto"
        options={[
          { value: 'grouped', label: '按对外名' },
          { value: 'ordered', label: '按顺序' },
        ]}
        onChange={(value) => onView(value === 'ordered' ? 'ordered' : 'grouped')}
      />
      <div className="flex min-w-0 flex-col gap-2 md:flex-row md:items-center">
        <Input
          data-testid="ai-target-search"
          aria-label="搜索目标"
          placeholder="搜索对外名、资源或上游模型"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
        />
        <span className="shrink-0 font-mono text-meta text-muted num">
          {visibleCount} / {totalCount}
        </span>
        <span className="shrink-0 text-meta text-muted">健康 {health}</span>
      </div>
    </div>
  );
}
