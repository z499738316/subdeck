import type { AiTargetForm, AiTargetResolution } from './ai-aggregate-model';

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
}

/** 分组：组键 = 目标自己的对外名，每个目标只入自己的组；组顺序 = targets[] 首次出现。 */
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
    const mapping = resolution.target.mapping;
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
  });
  return { groups: [...groups.values()], invalid };
}
