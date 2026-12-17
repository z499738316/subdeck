/*
 * 整包配置的策略组归一化：先建立名称表（组外壳），再解析成员引用。
 * 外壳校验先于成员解析；字段路径中的下标用原始下标 rawIndex。
 */
import { normalizeInterval } from '../interval.js';
import { subscriptionMemberName } from '../../b3b/subscription-id.js';
import {
  defaultProfileGroups,
  PROFILE_BUILTIN_POLICIES,
  PROFILE_DEFAULT_TEST_URL,
  PROFILE_GROUP_TYPES,
  PROFILE_LIMITS,
} from '../constants.js';
import type { ProfileAddError, ProfileGroup, ProfileReporter } from '../constants.js';
import { hasForbiddenNameChar, normalizeTestUrl, parseMemberEntry, textLength } from './parse.js';
import type { ParsedMemberEntry } from './parse.js';

export interface GroupShell extends ProfileGroup {
  rawMembers?: unknown[];
  rawMembersValid?: boolean;
  rawIndex?: number;
}

interface GroupRefs {
  groupNames: Set<string>;
  subscriptionNameSet: Set<string>;
}

interface RawGroupShape {
  name?: unknown;
  type?: unknown;
  testUrl?: unknown;
  interval?: unknown;
  members?: unknown;
}

function defaultGroupShells(
  groupShells: GroupShell[],
  groupIndexByName: Map<string, number>,
): void {
  const template = defaultProfileGroups();
  template.forEach((group, index) => {
    groupShells.push({
      ...group,
      members: [],
      rawMembers: [...group.members],
      rawMembersValid: true,
      rawIndex: index,
    });
    groupIndexByName.set(group.name, index);
  });
}

/** 校验策略组外壳与名称；不合法时报错并返回 null。 */
function checkGroupName(
  rawGroup: unknown,
  index: number,
  groupIndexByName: Map<string, number>,
  addError: ProfileAddError,
): string | null {
  if (!rawGroup || typeof rawGroup !== 'object' || Array.isArray(rawGroup)) {
    addError(`groups.${index}.name`, '策略组配置格式不正确');
    return null;
  }
  const name = subscriptionMemberName(rawGroup);
  if (!name) {
    addError(`groups.${index}.name`, '策略组名称不能为空');
    return null;
  }
  if (textLength(name) > 40) {
    addError(`groups.${index}.name`, '策略组名称不能超过 40 个字符');
    return null;
  }
  if (hasForbiddenNameChar(name)) {
    addError(`groups.${index}.name`, '策略组名称不能包含逗号、换行或控制字符');
    return null;
  }
  if (groupIndexByName.has(name)) {
    addError(`groups.${index}.name`, `策略组名称「${name}」重复`);
    return null;
  }
  return name;
}

function ownField(rawGroup: RawGroupShape, key: string): unknown {
  return Object.hasOwn(rawGroup, key) ? (rawGroup as Record<string, unknown>)[key] : undefined;
}

function customGroupShell(
  rawGroup: RawGroupShape,
  index: number,
  name: string,
  addError: ProfileAddError,
): GroupShell {
  const rawType = ownField(rawGroup, 'type');
  const type =
    typeof rawType === 'string' && PROFILE_GROUP_TYPES.includes(rawType) ? rawType : 'select';
  if (
    rawType !== undefined &&
    rawType !== null &&
    !(typeof rawType === 'string' && PROFILE_GROUP_TYPES.includes(rawType))
  ) {
    addError(`groups.${index}.type`, `策略组类型必须是 ${PROFILE_GROUP_TYPES.join(' / ')}`);
  }
  const testUrl = normalizeTestUrl(ownField(rawGroup, 'testUrl'));
  if (!testUrl.valid) {
    addError(`groups.${index}.testUrl`, '测试地址必须是合法的 http/https 地址');
  }
  const rawMembers = ownField(rawGroup, 'members');
  return {
    name,
    type,
    builtin: false,
    members: [],
    testUrl: testUrl.value,
    interval: normalizeInterval(ownField(rawGroup, 'interval'), 300),
    rawMembers: Array.isArray(rawMembers) ? rawMembers : [],
    rawMembersValid: rawMembers === undefined || Array.isArray(rawMembers),
    rawIndex: index,
  };
}

export function buildGroupShells(
  rawGroups: unknown,
  { addError }: ProfileReporter,
): { groupShells: GroupShell[]; groupIndexByName: Map<string, number> } {
  const groupShells: GroupShell[] = [];
  const groupIndexByName = new Map<string, number>();
  if (rawGroups === undefined || rawGroups === null) {
    defaultGroupShells(groupShells, groupIndexByName);
  } else if (!Array.isArray(rawGroups)) {
    addError('groups', '策略组列表格式不正确');
  } else {
    if (rawGroups.length > PROFILE_LIMITS.groups) {
      addError('groups', `策略组最多 ${PROFILE_LIMITS.groups} 个`);
    }
    rawGroups.slice(0, PROFILE_LIMITS.groups).forEach((rawGroup: unknown, index) => {
      const name = checkGroupName(rawGroup, index, groupIndexByName, addError);
      if (name === null) return;
      const builtin = PROFILE_BUILTIN_POLICIES.includes(name);
      if (builtin) {
        groupShells.push({
          name,
          type: 'select',
          builtin: true,
          members: [],
          testUrl: PROFILE_DEFAULT_TEST_URL,
          interval: 300,
          rawMembers: [],
        });
        groupIndexByName.set(name, groupShells.length - 1);
        return;
      }
      groupShells.push(
        customGroupShell(rawGroup as RawGroupShape, index, name, addError), // 边界：checkGroupName 已完成 object+非数组守卫
      );
      groupIndexByName.set(name, groupShells.length - 1);
    });
  }
  return { groupShells, groupIndexByName };
}

/** 推断成员类型：内置策略优先，未声明类型时组名优先于订阅名。 */
function memberType(
  member: ParsedMemberEntry,
  { groupNames, subscriptionNameSet }: GroupRefs,
): string {
  let type = member.type;
  if (PROFILE_BUILTIN_POLICIES.includes(member.name)) type = 'builtin';
  else if (!type) {
    if (groupNames.has(member.name)) type = 'group';
    else if (subscriptionNameSet.has(member.name)) type = 'subscription';
  }
  return type;
}

/** 校验成员引用是否存在；不存在时报错并返回 false。 */
function memberExists(
  group: GroupShell,
  memberIndex: number,
  member: ParsedMemberEntry,
  type: string,
  refs: GroupRefs,
  addError: ProfileAddError,
): boolean {
  const { groupNames, subscriptionNameSet } = refs;
  if (type === 'builtin') {
    if (!PROFILE_BUILTIN_POLICIES.includes(member.name)) {
      addError(
        `groups.${group.rawIndex}.members.${memberIndex}`,
        `内置策略只能是 DIRECT 或 REJECT`,
      );
      return false;
    }
  } else if (type === 'group') {
    if (!groupNames.has(member.name)) {
      addError(
        `groups.${group.rawIndex}.members.${memberIndex}`,
        `引用的策略组「${member.name}」不存在`,
      );
      return false;
    }
  } else if (type === 'subscription') {
    if (!subscriptionNameSet.has(member.name)) {
      addError(
        `groups.${group.rawIndex}.members.${memberIndex}`,
        `引用的代理订阅「${member.name}」不存在`,
      );
      return false;
    }
  } else {
    addError(
      `groups.${group.rawIndex}.members.${memberIndex}`,
      `引用的成员「${member.name}」不存在`,
    );
    return false;
  }
  return true;
}

function resolveMembersOf(group: GroupShell, refs: GroupRefs, addError: ProfileAddError): void {
  const rawMembers = group.rawMembers || [];
  if (!group.rawMembersValid) {
    addError(`groups.${group.rawIndex}.members`, '策略组成员列表格式不正确');
    return;
  }
  if (rawMembers.length > PROFILE_LIMITS.membersPerGroup) {
    addError(
      `groups.${group.rawIndex}.members`,
      `每个策略组最多 ${PROFILE_LIMITS.membersPerGroup} 个成员`,
    );
  }
  const seen = new Set<string>();
  for (let memberIndex = 0; memberIndex < rawMembers.length; memberIndex += 1) {
    if (group.members.length >= PROFILE_LIMITS.membersPerGroup) break;
    const member = parseMemberEntry(rawMembers[memberIndex]);
    if (!member.name) {
      addError(`groups.${group.rawIndex}.members.${memberIndex}`, '策略组成员名称不能为空');
      continue;
    }
    const type = memberType(member, refs);
    if (!memberExists(group, memberIndex, member, type, refs, addError)) continue;
    const key = `${type}:${member.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    group.members.push({ type, name: member.name });
  }
}

/** 解析自定义策略组的成员引用（写回 group.members）；内置组跳过。 */
export function resolveGroupMembers(
  groupShells: GroupShell[],
  refs: GroupRefs,
  { addError }: ProfileReporter,
): void {
  for (let index = 0; index < groupShells.length; index += 1) {
    const group = groupShells[index];
    if (group.builtin) continue;
    resolveMembersOf(group, refs, addError);
  }
}

export function outputGroups(groupShells: GroupShell[]): ProfileGroup[] {
  return groupShells.map((group) => ({
    name: group.name,
    type: group.type,
    builtin: Boolean(group.builtin),
    members: group.members.map((member) => ({ type: member.type, name: member.name })),
    testUrl: group.testUrl,
    interval: group.interval,
  }));
}
