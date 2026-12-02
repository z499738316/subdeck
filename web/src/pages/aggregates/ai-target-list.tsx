import * as React from 'react';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/common/loading-state';
import {
  aiAggregateSummary,
  aiHealthText,
  aiTargetViewOf,
  targetKeyOf,
  type AiTargetResolution,
} from './ai-aggregate-model';
import type { AggregateFormState } from './aggregate-model';
import {
  AiTargetGroupedView,
  AiTargetListToolbar,
  AiTargetModeNote,
  AiTargetOrderedView,
} from './ai-target-views';
import {
  duplicateTargetKeys,
  groupAiResolutions,
  type AiTargetActions,
  type AiTargetEntry,
} from './ai-target-groups';

type Patch = (next: Partial<AggregateFormState>) => void;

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
    { kind: 'remove'; key: string } | { kind: 'add' } | null
  >(null);
  React.useEffect(() => {
    if (!pending) return;
    const element =
      pending.kind === 'add'
        ? null
        : findBySuffix('[data-testid^="ai-target-remove-"]', pending.key);
    (element ?? addButtonRef.current)?.focus();
    setPending(null);
  }, [pending, addButtonRef]);
  return setPending;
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

function useTargetListModel(resolutions: AiTargetResolution[], mode: AggregateFormState['aiMode']) {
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
  return {
    search,
    setSearch,
    visible,
    visibleIndexes,
    visibleGroups,
    invalid,
    duplicates:
      aiTargetViewOf(mode) === 'grouped' ? duplicateTargetKeys(groups) : new Set<string>(),
    summary: aiAggregateSummary(resolutions),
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
  const model = useTargetListModel(resolutions, form.aiMode);
  if (loading) return <LoadingState variant="table" rows={3} label="正在加载模型资源" />;
  if (!resolutions.length) {
    return <AiTargetEmpty kind="none" onClearSearch={() => model.setSearch('')} />;
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <AiTargetListToolbar
        search={model.search}
        visibleCount={model.visible.length}
        totalCount={resolutions.length}
        health={known ? aiHealthText(model.summary) : '—'}
        onSearch={model.setSearch}
      />
      <AiTargetModeNote mode={form.aiMode} />
      {!model.visible.length ? (
        <AiTargetEmpty kind="search" onClearSearch={() => model.setSearch('')} />
      ) : aiTargetViewOf(form.aiMode) === 'grouped' ? (
        <AiTargetGroupedView
          groups={model.visibleGroups}
          invalid={model.invalid.filter((entry) => model.visibleIndexes.has(entry.index))}
          mode={form.aiMode}
          showErrors={showErrors}
          duplicates={model.duplicates}
          actions={actions}
          known={known}
          total={resolutions.length}
        />
      ) : (
        <AiTargetOrderedView
          entries={model.visible}
          mode={form.aiMode}
          showErrors={showErrors}
          duplicates={model.duplicates}
          actions={actions}
          total={resolutions.length}
        />
      )}
    </div>
  );
}
