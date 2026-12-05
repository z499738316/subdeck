import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';
import type { AggregateResourcesState } from './aggregate-model';
import {
  aiAggregateSummary,
  aiModeLabel,
  createAiTargets,
  resolveAiTargets,
} from './ai-aggregate-model';

export interface AiCardSummary {
  targets: number;
  /** null = 资源未就绪，展示 —。 */
  names: number | null;
  healthy: number | null;
  ready: boolean;
  mode: string;
  reason: string;
}

function resourcesReady(resources?: Resource[] | null, state?: AggregateResourcesState): boolean {
  if (state && (state.loading || state.error)) return false;
  return Boolean(resources);
}

export function aiCardSummary(
  aggregate: Aggregate,
  resources?: Resource[] | null,
  state?: AggregateResourcesState,
): AiCardSummary {
  const list = createAiTargets(aggregate.config);
  const ready = resourcesReady(resources, state);
  const reason = state?.error ? '模型资源加载失败' : '模型资源加载中';
  if (!ready) {
    return {
      targets: list.length,
      names: null,
      healthy: null,
      ready: false,
      mode: aiModeLabel(aggregate.config?.mode),
      reason,
    };
  }
  const summary = aiAggregateSummary(resolveAiTargets(list, resources));
  return {
    targets: list.length,
    names: summary.names,
    healthy: summary.healthy,
    ready: true,
    mode: aiModeLabel(aggregate.config?.mode),
    reason: '',
  };
}
