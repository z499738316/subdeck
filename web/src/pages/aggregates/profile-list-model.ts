import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';

export interface RuleOption {
  value: string;
  label: string;
}

export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (to < 0 || to >= items.length) return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function ruleOptions(resources: Resource[], aggregates: Aggregate[]): RuleOption[] {
  const resourceOptions = resources
    .filter((resource) => resource.kind === 'rules')
    .map((resource) => ({ value: `resource:${resource.id}`, label: `资源 · ${resource.name}` }));
  const aggregateOptions = aggregates
    .filter((aggregate) => aggregate.kind === 'rules' && aggregate.config?.ruleType === 'proxy')
    .map((aggregate) => ({
      value: `aggregate:${aggregate.id}`,
      label: `聚合 · ${aggregate.name}`,
    }));
  return [...resourceOptions, ...aggregateOptions];
}
