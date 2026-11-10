import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Aggregate, RuleFormat } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { toast } from '@/lib/toast';
import { useEnumParam, useStringParam } from '@/hooks/use-url-state';
import { AGGREGATE_KINDS, aggregateMatches, type AggregateFilter } from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';

const FILTERS: AggregateFilter[] = ['all', ...AGGREGATE_KINDS, 'mcp'];

export function useAggregatesData() {
  const [kind, setKind] = useEnumParam<AggregateFilter>('kind', FILTERS, 'all');
  const [search, setSearch] = useStringParam('q');
  const aggregates = useQuery({ queryKey: queryKeys.aggregates, queryFn: () => api.aggregates() });
  const subscriptions = useQuery({
    queryKey: queryKeys.subscriptions,
    queryFn: () => api.subscriptions(),
  });
  const resources = useQuery({ queryKey: queryKeys.resources, queryFn: () => api.resources() });
  const overview = useQuery({
    queryKey: ['substore', 'overview'],
    queryFn: () => api.substoreOverview(),
  });
  const items = React.useMemo(() => aggregates.data?.items || [], [aggregates.data]);
  const formats: RuleFormat[] = React.useMemo(
    () => aggregates.data?.formats || [],
    [aggregates.data],
  );
  const counts = React.useMemo(() => {
    const result: Record<string, number | null> = { all: items.length, mcp: null };
    for (const value of AGGREGATE_KINDS) {
      result[value] = items.filter((item) => item.kind === value).length;
    }
    return result;
  }, [items]);
  const totals = React.useMemo(
    () => ({
      total: items.length,
      enabled: items.filter((item) => item.enabled).length,
      protected: items.filter((item) => aggregateHasStoredToken(item)).length,
      cached: items.filter((item) => Number(item.cachedBytes) > 0).length,
    }),
    [items],
  );
  const filtered = React.useMemo(
    () => (kind === 'mcp' ? [] : items.filter((item) => aggregateMatches(item, kind, search))),
    [items, kind, search],
  );
  const refreshAll = () => {
    void aggregates.refetch();
    void subscriptions.refetch();
    void resources.refetch();
    void overview.refetch();
  };
  return {
    kind,
    setKind,
    search,
    setSearch,
    aggregates,
    subscriptions,
    resources,
    overview,
    formats,
    counts,
    totals,
    filtered,
    refreshAll,
  };
}

export function useAggregateTargets() {
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<Aggregate | null>(null);
  const [wizardTarget, setWizardTarget] = React.useState<Aggregate | null>(null);
  const [formatsTarget, setFormatsTarget] = React.useState<Aggregate | null>(null);
  const [checksTarget, setChecksTarget] = React.useState<Aggregate | null>(null);
  const [aiTarget, setAiTarget] = React.useState<Aggregate | null>(null);
  const [subscriptionsOpen, setSubscriptionsOpen] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<Aggregate | null>(null);
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  const openEditor = (aggregate: Aggregate | null) => {
    // Radix 受控弹窗没有 DialogTrigger，关闭时的回焦目标由这里记录。
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditing(aggregate);
    setEditorOpen(true);
  };
  return {
    editorOpen,
    setEditorOpen,
    editing,
    openEditor,
    wizardTarget,
    setWizardTarget,
    formatsTarget,
    setFormatsTarget,
    checksTarget,
    setChecksTarget,
    aiTarget,
    setAiTarget,
    subscriptionsOpen,
    setSubscriptionsOpen,
    deleteTarget,
    setDeleteTarget,
    returnFocusRef,
  };
}

export function useAggregateMutations(
  invalidate: () => Promise<unknown>,
  deleteTarget: Aggregate | null,
  setDeleteTarget: (value: Aggregate | null) => void,
) {
  const [deleting, setDeleting] = React.useState(false);
  const [togglingId, setTogglingId] = React.useState<number | null>(null);
  const toggle = async (aggregate: Aggregate, enabled: boolean) => {
    setTogglingId(aggregate.id);
    try {
      await api.setAggregateEnabled(aggregate.id, enabled);
      await invalidate();
      toast.success(enabled ? '聚合已发布' : '聚合已停用');
    } catch (err) {
      toast.error('切换失败', errorMessage(err));
    } finally {
      setTogglingId(null);
    }
  };
  const remove = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteAggregate(deleteTarget.id);
      secretVault.delete(aggregateSecretKey(deleteTarget.id));
      await invalidate();
      toast.success('聚合已删除');
      setDeleteTarget(null);
    } catch (err) {
      toast.error('删除失败', errorMessage(err));
    } finally {
      setDeleting(false);
    }
  };
  return { deleting, togglingId, toggle, remove };
}
