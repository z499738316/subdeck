/*
 * 策略组环检测：只跟踪自定义策略组之间的引用，只报第一个环。
 * 环错误直接写入 errors / fieldErrors，不经过 addError，因此不受 strict 控制（存量行为）。
 */
import type { ProfileFieldError } from '../constants.js';
import type { GroupShell } from './groups.js';

interface CycleReporter {
  errors: string[];
  fieldErrors: ProfileFieldError[];
}

function findGroupCycle(groupShells: GroupShell[]): string[] | null {
  const cycleGroups = new Map<string, string[]>(
    groupShells
      .filter((group) => !group.builtin)
      .map((group) => [
        group.name,
        group.members.filter((member) => member.type === 'group').map((member) => member.name),
      ]),
  );
  const color = new Map<string, number>();
  const stack: string[] = [];
  let reportedCycle: string[] | null = null;
  const visit = (name: string): void => {
    if (reportedCycle) return;
    const state = color.get(name) || 0;
    if (state === 1) {
      const start = stack.indexOf(name);
      const path = [...stack.slice(start), name];
      reportedCycle = path;
      return;
    }
    if (state === 2) return;
    color.set(name, 1);
    stack.push(name);
    for (const next of cycleGroups.get(name) || []) {
      if (cycleGroups.has(next)) visit(next);
      if (reportedCycle) return;
    }
    stack.pop();
    color.set(name, 2);
  };
  for (const name of cycleGroups.keys()) {
    visit(name);
    if (reportedCycle) break;
  }
  return reportedCycle;
}

/** 字段下标取组外壳表 groupIndexByName（不是原始下标）。 */
export function reportGroupCycle(
  groupShells: GroupShell[],
  groupIndexByName: Map<string, number>,
  { errors, fieldErrors }: CycleReporter,
): void {
  const reportedCycle = findGroupCycle(groupShells);
  if (reportedCycle) {
    const message = `策略组存在循环引用：${reportedCycle.join(' → ')}`;
    errors.push(message);
    const first = reportedCycle[0];
    const index = groupIndexByName.get(first);
    fieldErrors.push({
      field: index === undefined ? 'groups' : `groups.${index}.members`,
      message,
    });
  }
}
