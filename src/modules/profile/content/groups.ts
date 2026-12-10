/*
 * 整包配置的策略组输出计划：剔除没有可用成员的组（含被剔除组连锁），
 * 再决定最终规则与 RULE-SET 使用的策略。
 */
import { PROFILE_BUILTIN_POLICIES } from '../constants.js';
import type { NormalizedProfileConfig, ProfileGroup } from '../constants.js';
import type { ProxyProvider } from './sources.js';

export interface ResolvedGroupMembers {
  proxies: string[];
  use: string[];
}

export interface EmittedProfileGroup extends ResolvedGroupMembers {
  group: ProfileGroup;
}

type MemberResolver = (group: ProfileGroup) => ResolvedGroupMembers;

/** resolvedMembers 与剔除循环共享同一个 emitted 集合，emitted 只减不增。 */
function createMemberResolver(
  groupByName: Map<string, ProfileGroup>,
  providerByName: Map<string, ProxyProvider>,
  emitted: Set<string>,
): MemberResolver {
  return (group) => {
    const proxies: string[] = [];
    const use: string[] = [];
    for (const member of group.members || []) {
      if (member.type === 'builtin') {
        proxies.push(member.name);
      } else if (member.type === 'group') {
        const target = groupByName.get(member.name);
        if (!target) continue;
        if (target.builtin) {
          proxies.push(target.name);
        } else if (emitted.has(target.name)) {
          proxies.push(target.name);
        }
      } else if (member.type === 'subscription') {
        const provider = providerByName.get(member.name);
        if (provider) use.push(provider.name);
      }
    }
    return { proxies, use };
  };
}

function pruneEmptyGroups(
  config: NormalizedProfileConfig,
  emitted: Set<string>,
  resolvedMembers: MemberResolver,
): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of config.groups || []) {
      if (group.builtin || !emitted.has(group.name)) continue;
      const members = resolvedMembers(group);
      if (!members.proxies.length && !members.use.length) {
        emitted.delete(group.name);
        changed = true;
      }
    }
  }
}

export function planGroups(
  config: NormalizedProfileConfig,
  providers: ProxyProvider[],
  warnings: string[],
): { emitted: Set<string>; emittedGroups: EmittedProfileGroup[] } {
  const providerByName = new Map<string, ProxyProvider>(
    providers.map((provider) => [provider.name, provider]),
  );
  const groupByName = new Map<string, ProfileGroup>(
    (config.groups || []).map((group) => [group.name, group]),
  );
  const emitted = new Set(
    (config.groups || []).filter((group) => !group.builtin).map((group) => group.name),
  );
  const resolvedMembers = createMemberResolver(groupByName, providerByName, emitted);
  pruneEmptyGroups(config, emitted, resolvedMembers);

  const emittedGroups: EmittedProfileGroup[] = [];
  for (const group of config.groups || []) {
    if (group.builtin || !emitted.has(group.name)) continue;
    const members = resolvedMembers(group);
    if (!members.proxies.length && !members.use.length) continue;
    emittedGroups.push({ group, ...members });
  }
  for (const group of config.groups || []) {
    if (!group.builtin && !emitted.has(group.name)) {
      warnings.push(`策略组「${group.name}」没有可用成员，已跳过`);
    }
  }
  return { emitted, emittedGroups };
}

export function resolvePolicies(
  config: NormalizedProfileConfig,
  emitted: Set<string>,
  warnings: string[],
): { finalPolicy: string; rulePolicy: string } {
  let finalPolicy = config.final;
  if (!PROFILE_BUILTIN_POLICIES.includes(finalPolicy) && !emitted.has(finalPolicy)) {
    warnings.push(`最终规则引用的策略组「${finalPolicy}」不可用，已回退 DIRECT`);
    finalPolicy = 'DIRECT';
  }
  const rulePolicy = emitted.has('PROXY')
    ? 'PROXY'
    : emitted.has(finalPolicy)
      ? finalPolicy
      : 'DIRECT';
  return { finalPolicy, rulePolicy };
}
