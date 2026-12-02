import { targetKeyOf, type AiTargetForm, type AiTargetResolution } from './ai-aggregate-model';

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
