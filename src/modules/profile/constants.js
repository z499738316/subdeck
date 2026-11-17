/*
 * 整包配置（profile）常量与默认值：上限、策略组类型、内置策略、顶层设置白名单。
 * src/profile.js 原样 re-export；normalize/、content/ 直接从这里取，避免回头 import profile.js。
 */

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

export const PROFILE_SETTINGS = {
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

export function defaultProfileSettings() {
  const settings = {};
  for (const key of PROFILE_SETTING_ORDER) settings[key] = PROFILE_SETTINGS[key].default;
  return settings;
}

function defaultGroup(name, type, members, extra = {}) {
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

export function defaultProfileGroups() {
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
