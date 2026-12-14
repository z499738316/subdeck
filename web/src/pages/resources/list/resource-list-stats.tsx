import type { ReactNode } from 'react';
import { Boxes, CheckCircle2, CircleOff, Layers } from 'lucide-react';
import type { StatItem } from '@/components/common/page-toolbar';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { matchesFilter, type FilterKey } from './resource-filters';
import { LIST_TITLES } from './resource-list-copy';

export type ResourceSourceState = 'ready' | 'loading' | 'error';

function statValue(
  state: ResourceSourceState,
  value: number,
  reason: string,
): { value: ReactNode; hint?: ReactNode } {
  if (state === 'ready') return { value };
  return { value: '—', hint: state === 'loading' ? '加载中' : reason };
}

function countBy(
  items: ResourceSummary[],
  predicate: (resource: ResourceSummary) => boolean,
): number {
  return items.filter(predicate).length;
}

function resourceTypeStats(
  scope: ResourceSummary[],
  state: ResourceSourceState,
  label: string,
): StatItem[] {
  const enabled = countBy(scope, (resource) => resource.enabled === true);
  return [
    { key: 'resource-type', label, ...statValue(state, scope.length, '资源不可用') },
    {
      key: 'resource-enabled',
      label: '启用',
      tone: 'success',
      ...statValue(state, enabled, '资源不可用'),
    },
    {
      key: 'resource-disabled',
      label: '停用',
      ...statValue(state, scope.length - enabled, '资源不可用'),
    },
    {
      key: 'resource-third-party',
      label: '第三方来源',
      tone: 'info',
      ...statValue(
        state,
        countBy(scope, (resource) => Boolean(resource.sourceUrl)),
        '资源不可用',
      ),
    },
  ];
}

function ruleTypeStats(
  items: ResourceSummary[],
  filter: FilterKey,
  state: ResourceSourceState,
): StatItem[] {
  const rules = items.filter((resource) => resource.kind === 'rules');
  const byType = (type: string) => countBy(rules, (resource) => resource.ruleType === type);
  if (filter === 'rules') {
    return [
      {
        key: 'resource-proxy',
        label: '代理规则',
        ...statValue(state, byType('proxy'), '资源不可用'),
      },
      {
        key: 'resource-replace',
        label: '替换规则',
        ...statValue(state, byType('replace'), '资源不可用'),
      },
      { key: 'resource-toc', label: 'TOC 规则', ...statValue(state, byType('toc'), '资源不可用') },
      { key: 'resource-total', label: '规则总数', ...statValue(state, rules.length, '资源不可用') },
    ];
  }
  return resourceTypeStats(
    items.filter((resource) => matchesFilter(resource, filter)),
    state,
    LIST_TITLES[filter],
  );
}

/** 列表统计（02-ui §5.2）：按已加载资源派生，数据未就绪显示 `—`。 */
export function resourceListStats(
  items: ResourceSummary[],
  filter: FilterKey,
  state: ResourceSourceState,
): StatItem[] {
  if (filter === 'all') {
    const enabled = countBy(items, (resource) => resource.enabled === true);
    return [
      {
        key: 'resource-total',
        label: '资源总数',
        icon: Boxes,
        ...statValue(state, items.length, '资源不可用'),
      },
      {
        key: 'resource-enabled',
        label: '启用',
        icon: CheckCircle2,
        tone: 'success',
        ...statValue(state, enabled, '资源不可用'),
      },
      {
        key: 'resource-disabled',
        label: '停用',
        icon: CircleOff,
        ...statValue(state, items.length - enabled, '资源不可用'),
      },
      {
        key: 'resource-kinds',
        label: '类型',
        icon: Layers,
        ...statValue(state, new Set(items.map((resource) => resource.kind)).size, '资源不可用'),
      },
    ];
  }
  if (filter.startsWith('rules')) return ruleTypeStats(items, filter, state);
  return resourceTypeStats(
    items.filter((resource) => matchesFilter(resource, filter)),
    state,
    LIST_TITLES[filter],
  );
}
