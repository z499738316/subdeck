/*
 * 整包配置（profile）常量与默认值：上限、策略组类型、内置策略、顶层设置白名单。
 * src/profile.js 原样 re-export；normalize/、content/ 直接从这里取，避免回头 import profile.js。
 */

export type ProfileSettingValue = string | number | boolean;
export type ProfileSettings = Record<string, ProfileSettingValue>;

export interface ProfileMember {
  type: string;
  name: string;
}

export interface ProfileGroup {
  name: string;
  type: string;
  builtin: boolean;
  members: ProfileMember[];
  testUrl: string;
  interval: number;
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

// 类型别名（非 interface）：使归一化结果可按结构赋值给通用 config 记录类型。
export type NormalizedProfileConfig = {
  subscriptions: ProfileSubscription[];
  rules: ProfileRule[];
  groups: ProfileGroup[];
  settings: ProfileSettings;
  final: string;
};

export interface SkippedProfileItem {
  type: 'subscription' | 'rule';
  name?: string;
  reason: string;
}

export interface ProfileFieldError {
  field: string;
  message: string;
}

export type ProfileAddError = (field: string, message: string) => void;

export interface ProfileReporter {
  addError: ProfileAddError;
  addWarning(message: string): void;
}

export interface ProfileAggregateConfig {
  ruleType?: unknown;
  behavior?: string;
  format?: string;
}

export interface ProfileAggregateRow {
  id?: number;
  slug?: unknown;
  name?: string;
  kind?: string;
  config?: ProfileAggregateConfig;
  enabled?: unknown;
  expiresAt?: string | null;
  accessToken?: string;
}

export interface ProfileResourceRow {
  name?: string;
  kind?: string;
  ruleType?: unknown;
  behavior?: string;
  format?: string;
  enabled?: unknown;
}

export interface ProfileNormalizeDeps {
  findResourceById(id: unknown): ProfileResourceRow | null;
  isSubscriptionEnabled(name: string): boolean;
  readAggregateRow(id: unknown): ProfileAggregateRow | null;
}

export interface NormalizedProfileResult {
  config: NormalizedProfileConfig;
}

export interface ProfileContentDeps extends ProfileNormalizeDeps {
  normalizeProfileConfig(raw: unknown, options?: { strict?: boolean }): NormalizedProfileResult;
  subscriptionLinkInfo(
    name: string,
    options?: { create?: boolean },
  ): { publicPath: string; accessToken?: string } | null;
  subscriptionExists?: (name: string) => boolean;
}

export interface ProfilePortSetting {
  type: 'port';
  default: number;
}

export interface ProfileBoolSetting {
  type: 'bool';
  default: boolean;
}

export interface ProfileEnumSetting {
  type: 'enum';
  values: string[];
  default: string;
}

export type ProfileSettingSpec = ProfilePortSetting | ProfileBoolSetting | ProfileEnumSetting;

export const PROFILE_LIMITS = {
  subscriptions: 20,
  rules: 50,
  groups: 20,
  membersPerGroup: 50,
};

export const PROFILE_GROUP_TYPES = ['select', 'url-test', 'fallback', 'load-balance'];
export const PROFILE_BUILTIN_POLICIES = ['DIRECT', 'REJECT'];
export const PROFILE_DEFAULT_TEST_URL = 'https://www.gstatic.com/generate_204';
export const PROFILE_DEFAULT_FINAL = 'PROXY';

export const PROFILE_SETTINGS: Record<string, ProfileSettingSpec> = {
  'mixed-port': { type: 'port', default: 7890 },
  'allow-lan': { type: 'bool', default: false },
  mode: { type: 'enum', values: ['rule', 'global', 'direct'], default: 'rule' },
  'log-level': {
    type: 'enum',
    values: ['silent', 'error', 'warning', 'info', 'debug'],
    default: 'info',
  },
  ipv6: { type: 'bool', default: false },
  'unified-delay': { type: 'bool', default: true },
  'tcp-concurrent': { type: 'bool', default: true },
};

export const PROFILE_SETTING_ORDER = [
  'mixed-port',
  'allow-lan',
  'mode',
  'log-level',
  'ipv6',
  'unified-delay',
  'tcp-concurrent',
];

export const MAX_SUBSCRIPTION_NAME = 128;

export function defaultProfileSettings(): ProfileSettings {
  const settings: ProfileSettings = {};
  for (const key of PROFILE_SETTING_ORDER) settings[key] = PROFILE_SETTINGS[key].default;
  return settings;
}

function defaultGroup(
  name: string,
  type: string,
  members: ProfileMember[],
  extra: { builtin?: boolean } = {},
): ProfileGroup {
  return {
    name,
    type,
    builtin: PROFILE_BUILTIN_POLICIES.includes(name),
    members,
    testUrl: PROFILE_DEFAULT_TEST_URL,
    interval: 300,
    ...extra,
  };
}

export function defaultProfileGroups(): ProfileGroup[] {
  return [
    defaultGroup('PROXY', 'select', [
      { type: 'group', name: 'AUTO' },
      { type: 'builtin', name: 'DIRECT' },
    ]),
    defaultGroup('AUTO', 'url-test', []),
    defaultGroup('DIRECT', 'select', [], { builtin: true }),
    defaultGroup('REJECT', 'select', [], { builtin: true }),
  ];
}
