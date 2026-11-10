import type { Aggregate, JsonObject } from '@/lib/api-types';
import { asNumberArray, asRecord, asStringArray, toText } from './aggregate-model';

export interface ProfileMember {
  type?: string;
  name: string;
}

export interface ProfileSubscription {
  name: string;
  interval: number;
}

export interface ProfileRule {
  type: 'resource' | 'aggregate';
  id: number;
  name?: string;
  interval: number;
}

export interface ProfileGroup {
  name: string;
  type: string;
  builtin: boolean;
  members: ProfileMember[];
  testUrl: string;
  interval: number;
}

export interface ProfileConfig {
  subscriptions: ProfileSubscription[];
  rules: ProfileRule[];
  groups: ProfileGroup[];
  settings: Record<string, number | boolean | string>;
  final: string;
}

export const PROFILE_GROUP_TYPES = [
  { value: 'select', label: '手动选择' },
  { value: 'url-test', label: '自动测速' },
  { value: 'fallback', label: '故障转移' },
  { value: 'load-balance', label: '负载均衡' },
];

export const PROFILE_SETTING_FIELDS = [
  { key: 'mixed-port', label: '混合端口', kind: 'port', hint: '1–65535' },
  { key: 'allow-lan', label: '允许局域网', kind: 'bool' },
  {
    key: 'mode',
    label: '模式',
    kind: 'enum',
    options: [
      { value: 'rule', label: '规则' },
      { value: 'global', label: '全局' },
      { value: 'direct', label: '直连' },
    ],
  },
  {
    key: 'log-level',
    label: '日志级别',
    kind: 'enum',
    options: ['silent', 'error', 'warning', 'info', 'debug'].map((value) => ({
      value,
      label: value,
    })),
  },
  { key: 'ipv6', label: 'IPv6', kind: 'bool' },
  { key: 'unified-delay', label: '统一延迟', kind: 'bool' },
  { key: 'tcp-concurrent', label: 'TCP 并发', kind: 'bool' },
] as const;

const DEFAULT_GROUPS: ProfileGroup[] = [
  {
    name: 'PROXY',
    type: 'select',
    builtin: false,
    members: [
      { type: 'group', name: 'AUTO' },
      { type: 'builtin', name: 'DIRECT' },
    ],
    testUrl: 'https://www.gstatic.com/generate_204',
    interval: 300,
  },
  {
    name: 'AUTO',
    type: 'url-test',
    builtin: false,
    members: [],
    testUrl: 'https://www.gstatic.com/generate_204',
    interval: 300,
  },
  {
    name: 'DIRECT',
    type: 'select',
    builtin: true,
    members: [],
    testUrl: 'https://www.gstatic.com/generate_204',
    interval: 300,
  },
  {
    name: 'REJECT',
    type: 'select',
    builtin: true,
    members: [],
    testUrl: 'https://www.gstatic.com/generate_204',
    interval: 300,
  },
];

export function defaultProfileConfig(): ProfileConfig {
  return {
    subscriptions: [],
    rules: [],
    groups: DEFAULT_GROUPS.map((group) => ({
      ...group,
      members: group.members.map((member) => ({ ...member })),
    })),
    settings: {
      'mixed-port': 7890,
      'allow-lan': false,
      mode: 'rule',
      'log-level': 'info',
      ipv6: false,
      'unified-delay': true,
      'tcp-concurrent': true,
    },
    final: 'PROXY',
  };
}

function asMember(value: unknown): ProfileMember | null {
  const raw = asRecord(value);
  const name = toText(raw.name).trim();
  if (!name) return null;
  return { type: toText(raw.type) || undefined, name };
}

function asProfileSubscriptions(raw: unknown): ProfileSubscription[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const entry = asRecord(item);
      const name = toText(entry.name).trim();
      if (!name) return null;
      return { name, interval: Number(entry.interval) || 3600 };
    })
    .filter((item): item is ProfileSubscription => Boolean(item));
}

function asProfileRules(raw: unknown): ProfileRule[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const entry = asRecord(item);
      const id = Number(entry.id);
      if (!Number.isInteger(id) || id <= 0) return null;
      return {
        type: entry.type === 'aggregate' ? 'aggregate' : 'resource',
        id,
        name: toText(entry.name) || undefined,
        interval: Number(entry.interval) || 86400,
      } as ProfileRule;
    })
    .filter((item): item is ProfileRule => Boolean(item));
}

function asProfileGroups(raw: unknown): ProfileGroup[] {
  const groups = Array.isArray(raw)
    ? raw
        .map((item) => {
          const entry = asRecord(item);
          const name = toText(entry.name).trim();
          if (!name) return null;
          const seen = new Set<string>();
          const members = Array.isArray(entry.members)
            ? entry.members.map(asMember).filter((member): member is ProfileMember => {
                if (!member || seen.has(member.name)) return false;
                seen.add(member.name);
                return true;
              })
            : [];
          return {
            name,
            type: toText(entry.type, 'select') || 'select',
            builtin: entry.builtin === true || ['DIRECT', 'REJECT'].includes(name),
            members,
            testUrl: toText(entry.testUrl, 'https://www.gstatic.com/generate_204'),
            interval: Number(entry.interval) || 300,
          } as ProfileGroup;
        })
        .filter((item): item is ProfileGroup => Boolean(item))
    : [];
  if (groups.length) return groups;
  return defaultProfileConfig().groups.map((group) => ({
    ...group,
    members: group.members.map((member) => ({ ...member })),
  }));
}

function asProfileSettings(raw: unknown): ProfileConfig['settings'] {
  const source = asRecord(raw);
  const settings: Record<string, number | boolean | string> = {
    ...defaultProfileConfig().settings,
  };
  for (const field of PROFILE_SETTING_FIELDS) {
    const value = source[field.key];
    if (field.kind === 'bool' && typeof value === 'boolean') settings[field.key] = value;
    else if (
      field.kind === 'enum' &&
      typeof value === 'string' &&
      field.options.some((option) => option.value === value)
    ) {
      settings[field.key] = value;
    } else if (
      field.kind === 'port' &&
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= 65535
    ) {
      settings[field.key] = value;
    }
  }
  return settings;
}

export function asProfileConfig(raw: unknown): ProfileConfig {
  const config = asRecord(raw);
  return {
    subscriptions: asProfileSubscriptions(config.subscriptions),
    rules: asProfileRules(config.rules),
    groups: asProfileGroups(config.groups),
    settings: asProfileSettings(config.settings),
    final: toText(config.final, 'PROXY') || 'PROXY',
  };
}

export function profileStats(config: ProfileConfig) {
  return {
    subscriptions: config.subscriptions.length,
    rules: config.rules.length,
    groups: config.groups.length,
    members: config.groups.reduce((sum, group) => sum + group.members.length, 0),
  };
}

export function profileFinalOptions(config: ProfileConfig): { value: string; label: string }[] {
  const names = new Set([...config.groups.map((group) => group.name), 'DIRECT', 'REJECT']);
  return [...names].map((name) => ({ value: name, label: name }));
}

export function validateProfileConfig(config: ProfileConfig): string[] {
  const errors: string[] = [];
  if (config.subscriptions.length > 20) errors.push('代理订阅最多 20 个');
  if (new Set(config.subscriptions.map((item) => item.name)).size !== config.subscriptions.length) {
    errors.push('代理订阅名称不能重复');
  }
  for (const subscription of config.subscriptions) {
    if (!subscription.name.trim()) errors.push('代理订阅名称不能为空');
    if (subscription.interval < 300 || subscription.interval > 7 * 86400) {
      errors.push(`代理订阅「${subscription.name}」间隔需为 5 分钟–7 天`);
    }
  }
  if (config.rules.length > 50) errors.push('规则集最多 50 个');
  const ruleKeys = new Set(config.rules.map((rule) => `${rule.type}:${rule.id}`));
  if (ruleKeys.size !== config.rules.length) errors.push('规则集不能重复引用同一资源');
  if (config.groups.length > 20) errors.push('策略组最多 20 个');
  const names = new Set<string>();
  for (const group of config.groups) {
    const name = group.name.trim();
    if (!name) errors.push('策略组名称不能为空');
    if (Array.from(name).length > 40) errors.push('策略组名称不能超过 40 个字符');
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f,]/.test(name)) errors.push('策略组名称不能包含逗号或控制字符');
    if (names.has(name)) errors.push(`策略组名称「${name}」重复`);
    names.add(name);
  }
  for (const group of config.groups) {
    if (group.builtin) continue;
    if (!PROFILE_GROUP_TYPES.some((type) => type.value === group.type)) {
      errors.push(`策略组「${group.name}」类型无效`);
    }
    if (group.members.length > 50) errors.push(`策略组「${group.name}」最多 50 个成员`);
    const seen = new Set<string>();
    for (const member of group.members) {
      if (!member.name.trim()) continue;
      if (seen.has(member.name)) errors.push(`策略组「${group.name}」成员「${member.name}」重复`);
      seen.add(member.name);
    }
  }
  if (config.final !== 'DIRECT' && config.final !== 'REJECT' && !names.has(config.final)) {
    errors.push('最终规则必须选择 DIRECT、REJECT 或已存在的策略组');
  }
  return errors;
}

export function profileUpdatePayload(
  aggregate: Aggregate,
  name: string,
  enabled: boolean,
  config: ProfileConfig,
): JsonObject {
  return {
    name: name.trim(),
    slug: aggregate.slug,
    kind: 'profile',
    enabled,
    config: config as unknown as JsonObject,
    revision: aggregate.revision,
  };
}

export function profilePath(aggregate: Aggregate): string {
  return aggregate.publicPath || `/profile/${aggregate.slug}.yaml`;
}

export function profileRuleName(
  rule: ProfileRule,
  resources: JsonObject[],
  aggregates: Aggregate[],
) {
  if (rule.name) return rule.name;
  if (rule.type === 'aggregate') {
    return aggregates.find((item) => item.id === rule.id)?.name || `聚合 #${rule.id}`;
  }
  return toText(resources.find((item) => Number(item.id) === rule.id)?.name, `资源 #${rule.id}`);
}

export function uniqueGroupNames(config: ProfileConfig): string[] {
  return config.groups.map((group) => group.name).filter(Boolean);
}

export function clampInterval(value: string, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

export function idsOf(config: ProfileConfig): number[] {
  return asNumberArray(config.rules.map((rule) => rule.id));
}

export function tagLines(tags: unknown): string[] {
  return asStringArray(tags);
}
