import type { Resource } from '@/pages/aggregates/aggregate-types';
import { resolveAiTargets, type AiTargetForm, type AiTargetResolution } from './ai-aggregate-model';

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
