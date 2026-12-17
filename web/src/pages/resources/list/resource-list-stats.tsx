import type { ReactNode } from 'react';
import { Boxes, CheckCircle2, CircleOff, Layers } from 'lucide-react';
import type { StatItem } from '@/components/common/page-toolbar';
import type { ResourceListStats } from './resource-counts';
import type { FilterKey } from './resource-filters';
import { LIST_TITLES } from './resource-list-copy';

export type ResourceSourceState = 'ready' | 'loading' | 'error';

function statValue(
  state: ResourceSourceState,
  value: number | undefined,
  reason = '资源不可用',
): { value: ReactNode; hint?: ReactNode } {
  if (state === 'loading') return { value: '—', hint: '加载中' };
  if (state === 'error') return { value: '—', hint: reason };
  if (typeof value === 'number' && Number.isFinite(value)) return { value };
  return { value: '—', hint: '统计不可用' };
}

function kindCountOf(stats: ResourceListStats | null, key: string): number | undefined {
  if (!stats) return undefined;
  const kinds = stats.kinds as Record<string, number | undefined> | undefined;
  return kinds?.[key];
}

function ruleTypeCountOf(
  stats: ResourceListStats | null,
  key: 'proxy' | 'replace' | 'toc',
): number | undefined {
  if (!stats) return undefined;
  const ruleTypes = stats.ruleTypes as Record<string, number | undefined> | undefined;
  return ruleTypes?.[key];
}

function kindCounts(stats: ResourceListStats | null): number | undefined {
  if (!stats) return undefined;
  const kinds = stats.kinds as Record<string, number | undefined> | undefined;
  if (!kinds) return undefined;
  const values = Object.values(kinds);
  if (values.some((value) => typeof value !== 'number')) return undefined;
  return values.filter((value) => typeof value === 'number' && value > 0).length;
}

interface ResourceGroupStats {
  total?: number;
  enabled?: number;
  disabled?: number;
  thirdParty?: number;
}

function groupStatsOf(
  stats: ResourceListStats | null,
  bucket: 'byKind' | 'byRuleType',
  key: string,
): ResourceGroupStats | undefined {
  if (!stats) return undefined;
  const groups = stats[bucket] as unknown as
    Record<string, ResourceGroupStats | undefined> | undefined;
  const group = groups?.[key];
  return group && typeof group === 'object' ? group : undefined;
}

function resourceTypeStats(
  state: ResourceSourceState,
  label: string,
  group: ResourceGroupStats | undefined,
): StatItem[] {
  return [
    { key: 'resource-type', label, ...statValue(state, group?.total) },
    {
      key: 'resource-enabled',
      label: '启用',
      tone: 'success',
      ...statValue(state, group?.enabled),
    },
    {
      key: 'resource-disabled',
      label: '停用',
      ...statValue(state, group?.disabled),
    },
    {
      key: 'resource-third-party',
      label: '第三方来源',
      tone: 'info',
      ...statValue(state, group?.thirdParty),
    },
  ];
}

function ruleTypeStats(stats: ResourceListStats | null, state: ResourceSourceState): StatItem[] {
  return [
    {
      key: 'resource-proxy',
      label: '代理规则',
      ...statValue(state, ruleTypeCountOf(stats, 'proxy')),
    },
    {
      key: 'resource-replace',
      label: '替换规则',
      ...statValue(state, ruleTypeCountOf(stats, 'replace')),
    },
    {
      key: 'resource-toc',
      label: 'TOC 规则',
      ...statValue(state, ruleTypeCountOf(stats, 'toc')),
    },
    {
      key: 'resource-total',
      label: '规则总数',
      ...statValue(state, kindCountOf(stats, 'rules')),
    },
  ];
}

/** 列表统计（02-ui §5.2）：取服务端 meta.stats 全量统计；缺失/加载/失败显示 `—`。 */
export function resourceListStats(
  stats: ResourceListStats | null,
  filter: FilterKey,
  state: ResourceSourceState,
): StatItem[] {
  if (filter === 'all') {
    return [
      {
        key: 'resource-total',
        label: '资源总数',
        icon: Boxes,
        ...statValue(state, stats?.total),
      },
      {
        key: 'resource-enabled',
        label: '启用',
        icon: CheckCircle2,
        tone: 'success',
        ...statValue(state, stats?.enabled),
      },
      {
        key: 'resource-disabled',
        label: '停用',
        icon: CircleOff,
        ...statValue(state, stats?.disabled),
      },
      {
        key: 'resource-kinds',
        label: '类型',
        icon: Layers,
        ...statValue(state, kindCounts(stats)),
      },
    ];
  }
  if (filter === 'rules') return ruleTypeStats(stats, state);
  if (filter === 'rules:proxy') {
    return resourceTypeStats(
      state,
      LIST_TITLES[filter],
      groupStatsOf(stats, 'byRuleType', 'proxy'),
    );
  }
  if (filter === 'rules:replace') {
    return resourceTypeStats(
      state,
      LIST_TITLES[filter],
      groupStatsOf(stats, 'byRuleType', 'replace'),
    );
  }
  if (filter === 'rules:toc') {
    return resourceTypeStats(state, LIST_TITLES[filter], groupStatsOf(stats, 'byRuleType', 'toc'));
  }
  return resourceTypeStats(state, LIST_TITLES[filter], groupStatsOf(stats, 'byKind', filter));
}
