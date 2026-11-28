import * as React from 'react';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/common/loading-state';
import {
  aiAggregateSummary,
  aiHealthText,
  targetKeyOf,
  type AiTargetForm,
  type AiTargetResolution,
} from './ai-aggregate-model';
import type { AggregateFormState } from './aggregate-model';
import { AiTargetGroupedView, AiTargetListToolbar, AiTargetOrderedView } from './ai-target-views';

export type AiTargetView = 'grouped' | 'ordered';
type Patch = (next: Partial<AggregateFormState>) => void;

export interface AiTargetEntry {
  resolution: AiTargetResolution;
  index: number;
}

export interface AiTargetGroup {
  mapping: string;
  types: string[];
  entries: AiTargetEntry[];
}

export interface AiTargetActions {
  update: (index: number, next: Partial<AiTargetForm>) => void;
  move: (index: number, offset: number) => void;
  remove: (index: number) => void;
  commit: (duplicate: boolean) => void;
}

export { aiEditorResolutions, pendingResolution } from './ai-target-views';

/** 分组：组顺序 = targets[] 首次出现；row 缺失时回退上游 model 便于待校验展示。 */
export function groupAiResolutions(resolutions: AiTargetResolution[]): {
  groups: AiTargetGroup[];
  invalid: AiTargetEntry[];
} {
  const groups = new Map<string, AiTargetGroup>();
  const invalid: AiTargetEntry[] = [];
  resolutions.forEach((resolution, index) => {
    if (resolution.issue) {
      invalid.push({ resolution, index });
      return;
    }
    const mappings = resolution.row?.mappings?.length
      ? resolution.row.mappings
      : [resolution.target.model];
    for (const mapping of mappings) {
      const group = groups.get(mapping);
      if (group) {
        group.entries.push({ resolution, index });
        if (!group.types.includes(resolution.target.type)) group.types.push(resolution.target.type);
      } else {
        groups.set(mapping, {
          mapping,
          types: [resolution.target.type],
          entries: [{ resolution, index }],
        });
      }
    }
  });
  return { groups: [...groups.values()], invalid };
}

export function duplicateTargetKeys(groups: AiTargetGroup[]): Set<string> {
  const counts = new Map<string, number>();
  for (const group of groups) {
    for (const entry of group.entries) {
      const key = targetKeyOf(entry.resolution.target);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([key]) => key));
}

function haystackOf(resolution: AiTargetResolution): string {
  return [
    resolution.target.model,
    resolution.resource?.name || '',
    ...(resolution.row?.mappings || []),
  ]
    .join(' ')
    .toLowerCase();
}

function visibleEntries(resolutions: AiTargetResolution[], search: string): AiTargetEntry[] {
  const query = search.trim().toLowerCase();
  return resolutions
    .map((resolution, index) => ({ resolution, index }))
    .filter(({ resolution }) => !query || haystackOf(resolution).includes(query));
}

function useTargetFocus(addButtonRef: React.RefObject<HTMLButtonElement | null>) {
  const [pending, setPending] = React.useState<
    { kind: 'priority' | 'remove'; key: string } | { kind: 'add' } | null
  >(null);
  React.useEffect(() => {
    if (!pending) return;
    const element = pendingElement(pending, addButtonRef);
    (element ?? addButtonRef.current)?.focus();
    setPending(null);
  }, [pending, addButtonRef]);
  return setPending;
}

function pendingElement(
  pending: { kind: 'priority' | 'remove'; key: string } | { kind: 'add' },
  addButtonRef: React.RefObject<HTMLButtonElement | null>,
): HTMLElement | null {
  if (pending.kind === 'add') return addButtonRef.current;
  if (pending.kind === 'priority') {
    return findBySuffix('input[data-testid^="ai-priority-"]', pending.key);
  }
  return findBySuffix('[data-testid^="ai-target-remove-"]', pending.key);
}

function findBySuffix(selector: string, key: string): HTMLElement | null {
  const nodes = document.querySelectorAll<HTMLElement>(selector);
  return [...nodes].find((node) => node.dataset.testid?.endsWith(`-${key}`)) || null;
}

function AiTargetEmpty({
  kind,
  onClearSearch,
}: {
  kind: 'none' | 'search';
  onClearSearch: () => void;
}) {
  if (kind === 'none') {
    return (
      <div
        data-testid="ai-targets-empty"
        className="rounded-md border border-border-soft bg-surface-sunken px-4 py-6 text-center"
      >
        <p className="text-body text-text">还没有目标。</p>
        <p className="text-meta text-muted">使用「添加目标」选择 AI 模型行。</p>
      </div>
    );
  }
  return (
    <div
      data-testid="ai-targets-empty"
      className="flex flex-col items-center gap-2 rounded-md border border-border-soft bg-surface-sunken px-4 py-6 text-center"
    >
      <p className="text-body text-text">没有匹配的目标。</p>
      <Button variant="secondary" size="sm" onClick={onClearSearch}>
        清除搜索
      </Button>
    </div>
  );
}

export interface AiTargetListProps {
  form: AggregateFormState;
  patch: Patch;
  resolutions: AiTargetResolution[];
  known: boolean;
  loading: boolean;
  showErrors: boolean;
  onAnnounce: (message: string) => void;
  addButtonRef: React.RefObject<HTMLButtonElement | null>;
}

function useTargetActions(
  form: AggregateFormState,
  patch: Patch,
  onAnnounce: (message: string) => void,
  requestFocus: ReturnType<typeof useTargetFocus>,
): AiTargetActions {
  return React.useMemo(
    () => ({
      update: (index, next) =>
        patch({
          aiTargets: form.aiTargets.map((target, current) =>
            current === index ? { ...target, ...next } : target,
          ),
        }),
      move: (index, offset) => {
        const target = index + offset;
        if (target < 0 || target >= form.aiTargets.length) return;
        const next = [...form.aiTargets];
        [next[index], next[target]] = [next[target], next[index]];
        patch({ aiTargets: next });
        onAnnounce(`${offset < 0 ? '已上移' : '已下移'}，当前第 ${target + 1} 个`);
      },
      remove: (index) => {
        const fallback = form.aiTargets[index + 1] ?? form.aiTargets[index - 1];
        const next = form.aiTargets.filter((_, current) => current !== index);
        patch({ aiTargets: next });
        onAnnounce(`已移除目标，剩 ${next.length} 个`);
        requestFocus(fallback ? { kind: 'remove', key: targetKeyOf(fallback) } : { kind: 'add' });
      },
      commit: (duplicate) => {
        if (duplicate) onAnnounce('已同步目标');
      },
    }),
    [form.aiTargets, patch, onAnnounce, requestFocus],
  );
}

function useTargetListModel(
  resolutions: AiTargetResolution[],
  onAnnounce: (message: string) => void,
) {
  const [view, setView] = React.useState<AiTargetView>('grouped');
  const [search, setSearch] = React.useState('');
  const visible = visibleEntries(resolutions, search);
  const { groups, invalid } = groupAiResolutions(resolutions);
  const visibleIndexes = new Set(visible.map((entry) => entry.index));
  const visibleGroups = groups
    .map((group) => ({
      ...group,
      entries: group.entries.filter((entry) => visibleIndexes.has(entry.index)),
    }))
    .filter((group) => group.entries.length);
  const switchView = (next: AiTargetView) => {
    if (next === view) return;
    setView(next);
    onAnnounce(`已切换到${next === 'ordered' ? '按顺序' : '按对外名'}视图`);
  };
  return {
    view,
    search,
    setSearch,
    visible,
    visibleIndexes,
    visibleGroups,
    invalid,
    duplicates: duplicateTargetKeys(groups),
    summary: aiAggregateSummary(resolutions),
    switchView,
  };
}

export function AiTargetList({
  form,
  patch,
  resolutions,
  known,
  loading,
  showErrors,
  onAnnounce,
  addButtonRef,
}: AiTargetListProps) {
  const requestFocus = useTargetFocus(addButtonRef);
  const actions = useTargetActions(form, patch, onAnnounce, requestFocus);
  const model = useTargetListModel(resolutions, onAnnounce);
  if (loading) return <LoadingState variant="table" rows={3} label="正在加载模型资源" />;
  if (!resolutions.length) {
    return <AiTargetEmpty kind="none" onClearSearch={() => model.setSearch('')} />;
  }
  return (
    <AiTargetListContent
      form={form}
      resolutions={resolutions}
      known={known}
      showErrors={showErrors}
      actions={actions}
      model={model}
      requestFocus={requestFocus}
    />
  );
}

function AiTargetListContent({
  form,
  resolutions,
  known,
  showErrors,
  actions,
  model,
  requestFocus,
}: {
  form: AggregateFormState;
  resolutions: AiTargetResolution[];
  known: boolean;
  showErrors: boolean;
  actions: AiTargetActions;
  model: ReturnType<typeof useTargetListModel>;
  requestFocus: ReturnType<typeof useTargetFocus>;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <AiTargetListToolbar
        view={model.view}
        search={model.search}
        visibleCount={model.visible.length}
        totalCount={resolutions.length}
        health={known ? aiHealthText(model.summary) : '—'}
        onView={model.switchView}
        onSearch={model.setSearch}
      />
      <AiTargetViewBody
        form={form}
        resolutions={resolutions}
        known={known}
        showErrors={showErrors}
        actions={actions}
        model={model}
        requestFocus={requestFocus}
      />
    </div>
  );
}

function AiTargetViewBody({
  form,
  resolutions,
  known,
  showErrors,
  actions,
  model,
  requestFocus,
}: {
  form: AggregateFormState;
  resolutions: AiTargetResolution[];
  known: boolean;
  showErrors: boolean;
  actions: AiTargetActions;
  model: ReturnType<typeof useTargetListModel>;
  requestFocus: ReturnType<typeof useTargetFocus>;
}) {
  const emptyKind = !model.visible.length ? 'search' : null;
  return emptyKind ? (
    <AiTargetEmpty kind={emptyKind} onClearSearch={() => model.setSearch('')} />
  ) : model.view === 'grouped' ? (
    <AiTargetGroupedView
      groups={model.visibleGroups}
      invalid={model.invalid.filter((entry) => model.visibleIndexes.has(entry.index))}
      mode={form.aiMode}
      showErrors={showErrors}
      duplicates={model.duplicates}
      actions={actions}
      known={known}
      showOrderHint={resolutions.length > 1}
      onFocusOrdered={() => {
        model.switchView('ordered');
        const first = form.aiTargets[0];
        if (first) requestFocus({ kind: 'priority', key: targetKeyOf(first) });
      }}
    />
  ) : (
    <AiTargetOrderedView
      entries={model.visible}
      mode={form.aiMode}
      showErrors={showErrors}
      duplicates={model.duplicates}
      actions={actions}
    />
  );
}
