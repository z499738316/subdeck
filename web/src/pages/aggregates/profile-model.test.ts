import { describe, expect, it } from 'vitest';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import {
  asProfileConfig,
  clampInterval,
  defaultProfileConfig,
  idsOf,
  profileFinalOptions,
  profilePath,
  profileRuleName,
  profileStats,
  profileUpdatePayload,
  validateProfileConfig,
} from './profile-model';

function profileAggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 9,
    slug: 'profile-main',
    name: '整包配置',
    kind: 'profile',
    collection: 'default',
    config: {},
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 5,
    cachedAt: '',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-10T00:00:00Z',
    subscriptions: [],
    publicPath: '/profile/profile-main.yaml',
    stats: {},
    ...overrides,
  };
}

describe('asProfileConfig', () => {
  it('returns the default template when config is empty', () => {
    const config = asProfileConfig(null);
    expect(config.groups.map((group) => group.name)).toEqual(['PROXY', 'AUTO', 'DIRECT', 'REJECT']);
    expect(config.final).toBe('PROXY');
    expect(config.settings['mixed-port']).toBe(7890);
  });

  it('keeps valid entries and drops malformed ones', () => {
    const config = asProfileConfig({
      subscriptions: [{ name: 'a', interval: 600 }, { interval: 300 }, { name: 'a', interval: 0 }],
      rules: [
        { type: 'resource', id: 2, interval: 60 },
        { type: 'aggregate', id: 3 },
        { type: 'resource', id: -1 },
        { type: 'resource', id: 'x' },
      ],
      groups: [
        { name: 'CUSTOM', type: 'url-test', members: [{ name: 'a' }, { name: 'a' }, { name: '' }] },
        { name: 'DIRECT', builtin: false },
        { name: '  ' },
      ],
      settings: { 'mixed-port': 7891, 'unknown-key': 1, ipv6: true, mode: 42 },
      final: 'CUSTOM',
    });
    expect(config.subscriptions).toEqual([
      { name: 'a', interval: 600 },
      { name: 'a', interval: 3600 },
    ]);
    expect(config.rules).toEqual([
      { type: 'resource', id: 2, name: undefined, interval: 60 },
      { type: 'aggregate', id: 3, name: undefined, interval: 86400 },
    ]);
    expect(config.groups.map((group) => group.name)).toEqual(['CUSTOM', 'DIRECT']);
    expect(config.groups[0].members).toEqual([{ type: undefined, name: 'a' }]);
    expect(config.groups[1].builtin).toBe(true);
    expect(config.settings['mixed-port']).toBe(7891);
    expect(config.settings.ipv6).toBe(true);
    expect(config.settings).not.toHaveProperty('unknown-key');
    expect(config.settings.mode).toBe('rule');
  });
});

describe('validateProfileConfig', () => {
  it('accepts the default template', () => {
    expect(validateProfileConfig(defaultProfileConfig())).toEqual([]);
  });

  it('rejects duplicate names, invalid final and oversized lists', () => {
    const config = defaultProfileConfig();
    config.subscriptions = [
      { name: 'a', interval: 300 },
      { name: 'a', interval: 300 },
    ];
    config.groups = [...config.groups, { ...config.groups[0], members: [] }];
    config.final = 'MISSING';
    const errors = validateProfileConfig(config);
    expect(errors).toContain('代理订阅名称不能重复');
    expect(errors.some((item) => item.includes('重复'))).toBe(true);
    expect(errors).toContain('最终规则必须选择 DIRECT、REJECT 或已存在的策略组');
  });

  it('validates group types, members and duplicate member names', () => {
    const config = defaultProfileConfig();
    config.groups.push({
      name: 'CUSTOM',
      type: 'unknown',
      builtin: false,
      members: [{ name: 'a' }, { name: 'a' }],
      testUrl: '',
      interval: 300,
    });
    const errors = validateProfileConfig(config);
    expect(errors.some((item) => item.includes('类型无效'))).toBe(true);
    expect(errors.some((item) => item.includes('成员「a」重复'))).toBe(true);
  });

  it('allows DIRECT and REJECT as final', () => {
    const config = defaultProfileConfig();
    config.final = 'DIRECT';
    expect(validateProfileConfig(config)).toEqual([]);
    config.final = 'REJECT';
    expect(validateProfileConfig(config)).toEqual([]);
  });
});

describe('profile payload and helpers', () => {
  it('includes slug, kind and enabled; revision 由 If-Match 传递', () => {
    const payload = profileUpdatePayload(
      profileAggregate(),
      ' 新名字 ',
      false,
      defaultProfileConfig(),
    );
    expect(payload).toMatchObject({
      name: '新名字',
      slug: 'profile-main',
      kind: 'profile',
      enabled: false,
    });
    expect(payload).not.toHaveProperty('revision');
    expect(payload.config.final).toBe('PROXY');
  });

  it('derives stats, final options and rule labels', () => {
    const config = defaultProfileConfig();
    expect(profileStats(config)).toEqual({ subscriptions: 0, rules: 0, groups: 4, members: 2 });
    expect(profileFinalOptions(config).map((item) => item.value)).toContain('AUTO');
    expect(
      profileRuleName({ type: 'resource', id: 2, interval: 60 }, [{ id: 2, name: '规则资源' }], []),
    ).toBe('规则资源');
    expect(
      profileRuleName(
        { type: 'aggregate', id: 3, interval: 60 },
        [],
        [profileAggregate({ id: 3, name: '规则聚合' })],
      ),
    ).toBe('规则聚合');
    expect(idsOf(config)).toEqual([]);
    // 公开路径只取服务端 publicPath；不再由 slug 拼 /profile/<slug>.yaml。
    expect(profilePath(profileAggregate())).toBe('/profile/profile-main.yaml');
    expect(profilePath(profileAggregate({ publicPath: '' }))).toBe('');
    expect(clampInterval('999', 300, 30, 86400)).toBe(999);
    expect(clampInterval('nope', 300, 30, 86400)).toBe(300);
    expect(clampInterval('-1', 300, 30, 86400)).toBe(30);
  });
});
