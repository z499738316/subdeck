import { aiModelRows, type AiModelRowView } from '@/lib/ai-models';
import type { Resource } from '@/pages/aggregates/aggregate-types';
import { targetKeyOf, type AiTargetForm } from './ai-aggregate-model';

export interface PickerCandidate {
  key: string;
  resource: Resource;
  row: AiModelRowView;
  reason: string | null;
}

export interface PickerGroup {
  resource: Resource;
  candidates: PickerCandidate[];
}

function candidateKey(resource: Resource, row: AiModelRowView): string {
  return `${resource.id}-${row.model}-${row.effectiveType}`;
}

function uniqueCandidateKey(resource: Resource, row: AiModelRowView, ambiguous: boolean): string {
  const base = candidateKey(resource, row);
  return ambiguous ? `${base}-row${row.index}` : base;
}

export function hasKeyOf(resource: Resource): boolean {
  return resource.ai?.auth === 'none' || Boolean(resource.ai?.hasKey);
}

function ambiguousKeysOf(resource: Resource): Set<string> {
  const counts = new Map<string, number>();
  for (const row of aiModelRows(resource.ai)) {
    const key = `${row.model}\u0000${row.effectiveType}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([key]) => key));
}

function candidateReason(
  resource: Resource,
  row: AiModelRowView,
  added: Set<string>,
  ambiguous: Set<string>,
): string | null {
  if (added.has(candidateKey(resource, row))) return '已添加';
  if (ambiguous.has(`${row.model}\u0000${row.effectiveType}`)) return '无法唯一定位';
  if (!resource.enabled) return '资源停用';
  if (!row.enabled) return '模型行停用';
  if (!hasKeyOf(resource)) return '无可用密钥';
  return null;
}

export function pickerGroups(resources: Resource[], targets: AiTargetForm[]): PickerGroup[] {
  const added = new Set(targets.map(targetKeyOf));
  return resources
    .filter((resource) => resource.kind === 'ai_model')
    .map((resource) => {
      const ambiguous = ambiguousKeysOf(resource);
      return {
        resource,
        candidates: aiModelRows(resource.ai).map((row) => {
          const isAmbiguous = ambiguous.has(`${row.model}\u0000${row.effectiveType}`);
          return {
            key: uniqueCandidateKey(resource, row, isAmbiguous),
            resource,
            row,
            reason: candidateReason(resource, row, added, ambiguous),
          };
        }),
      };
    })
    .filter((group) => group.candidates.length > 0);
}

function searchMatches(candidate: PickerCandidate, query: string): boolean {
  if (!query) return true;
  const haystack = [candidate.resource.name, candidate.row.model, ...candidate.row.mappings]
    .join(' ')
    .toLowerCase();
  return haystack.includes(query);
}

export function filterGroups(groups: PickerGroup[], type: string, search: string): PickerGroup[] {
  const query = search.trim().toLowerCase();
  return groups
    .map((group) => ({
      ...group,
      candidates: group.candidates.filter(
        (candidate) =>
          (type === 'all' || candidate.row.effectiveType === type) &&
          searchMatches(candidate, query),
      ),
    }))
    .filter((group) => group.candidates.length > 0);
}
