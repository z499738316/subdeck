/*
 * 策略组环检测：只跟踪自定义策略组之间的引用，只报第一个环。
 * 环错误直接写入 errors / fieldErrors，不经过 addError，因此不受 strict 控制（存量行为）。
 */

function findGroupCycle(groupShells) {
  const cycleGroups = new Map(
    groupShells
      .filter((group) => !group.builtin)
      .map((group) => [
        group.name,
        group.members.filter((member) => member.type === 'group').map((member) => member.name),
      ]),
  );
  const color = new Map();
  const stack = [];
  let reportedCycle = null;
  const visit = (name) => {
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
export function reportGroupCycle(groupShells, groupIndexByName, { errors, fieldErrors }) {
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
