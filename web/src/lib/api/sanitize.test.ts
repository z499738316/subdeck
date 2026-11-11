import { afterEach, describe, expect, it } from 'vitest';
import type {
  Aggregate,
  AggregateListResponse,
  AggregateResponse,
  ResourceListResponse,
  ResourceResponse,
} from '@/lib/api-types';
import { aggregateSecretKey, resourceSecretKey, secretVault } from '@/lib/secret-vault';
import { createAggregateForm } from '@/pages/aggregates/aggregate-model';
import { aggregateHasStoredToken, tokenFormErrors } from '@/pages/aggregates/aggregate-token';
import {
  sanitizeAggregateList,
  sanitizeAggregateResponse,
  sanitizeResourceList,
  sanitizeResourceResponse,
} from './sanitize';

/*
 * N4-f：非 profile 聚合的 accessToken 不能进入 Query 缓存，但“已设置”这个
 * 非敏感布尔必须在 sanitize 阶段写进缓存对象，供路由往返/缓存命中时识别。
 */

const TOKEN = 'R1-T-cache-token-123456';

afterEach(() => {
  secretVault.clear();
});

function rawAggregate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 77,
    slug: 'rules-cache',
    name: '缓存规则聚合',
    kind: 'rules',
    collection: 'default',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [1],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 1,
    cachedAt: '',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-10T00:00:00.000Z',
    subscriptions: [],
    publicPath: '/rules/proxy/rules-cache.list',
    stats: { ruleType: 'proxy', rules: 1, enabledRules: 1 },
    ...overrides,
  };
}

function sanitizeList(...items: Record<string, unknown>[]): AggregateListResponse {
  return sanitizeAggregateList({
    items,
    formats: [],
  } as unknown as AggregateListResponse);
}

describe('sanitizeAggregateList 非 profile 密钥标记（N4-f）', () => {
  it('带 token 时缓存对象只有布尔标记，没有明文 token', () => {
    const raw = sanitizeList(rawAggregate({ accessToken: TOKEN }));

    const item = raw.items[0];
    expect(item.stats.hasAccessToken).toBe(true);
    expect(item.stats.rules).toBe(1);
    expect('accessToken' in item).toBe(false);
    expect(JSON.stringify(raw)).not.toContain(TOKEN);
    expect(secretVault.get(aggregateSecretKey(77))).toBe(TOKEN);
  });

  it('vault 清空（模拟路由离开）后，缓存布尔仍判定为受保护且表单为启用态', () => {
    const item = sanitizeList(rawAggregate({ accessToken: TOKEN })).items[0];

    secretVault.clear();
    expect(secretVault.has(aggregateSecretKey(77))).toBe(false);
    expect(aggregateHasStoredToken(item)).toBe(true);
    const form = createAggregateForm(item);
    expect(form.tokenEnabled).toBe(true);
    expect(form.tokenKind).toBe('keep');
    expect(tokenFormErrors(form, item)).toEqual([]);
  });

  it('响应不含 token 时不写布尔标记，清空 vault 后回落为未保护', () => {
    const item = sanitizeList(rawAggregate({ accessToken: '' })).items[0];

    expect(item.stats.hasAccessToken).toBeUndefined();
    secretVault.clear();
    expect(aggregateHasStoredToken(item)).toBe(false);
    expect(createAggregateForm(item).tokenEnabled).toBe(false);
  });

  it('多条聚合并存时只标记有 token 的条目，profile 既有 stats 不受影响', () => {
    const response = sanitizeList(
      rawAggregate({ id: 77, accessToken: TOKEN }),
      rawAggregate({ id: 78, kind: 'profile', config: {}, stats: {}, accessToken: '' }),
      rawAggregate({ id: 79, kind: 'substore', accessToken: '' }),
    );

    expect(response.items.map((item) => Boolean(item.stats.hasAccessToken))).toEqual([
      true,
      false,
      false,
    ]);
    expect(response.items[2].stats).toEqual({ ruleType: 'proxy', rules: 1, enabledRules: 1 });
  });
});

describe('sanitizeAggregate 显式空 token 的 vault 清理', () => {
  it('显式空 token 表示已清除，删除 vault 中既有密钥且不写布尔标记', () => {
    secretVault.set(aggregateSecretKey(77), TOKEN);

    const item = sanitizeList(rawAggregate({ id: 77, accessToken: '' })).items[0];

    expect(secretVault.has(aggregateSecretKey(77))).toBe(false);
    expect(secretVault.get(aggregateSecretKey(77))).toBeNull();
    expect(aggregateHasStoredToken(item)).toBe(false);
    expect(item.stats.hasAccessToken).toBeUndefined();
    expect('accessToken' in item).toBe(false);
    expect(JSON.stringify(item)).not.toContain(TOKEN);
  });

  it('响应字段缺失时不删除 vault 中既有密钥', () => {
    const raw = rawAggregate({ id: 77 });
    delete raw.accessToken;
    secretVault.set(aggregateSecretKey(77), TOKEN);

    const item = sanitizeList(raw).items[0];

    expect(secretVault.get(aggregateSecretKey(77))).toBe(TOKEN);
    expect(aggregateHasStoredToken(item)).toBe(true);
    expect('accessToken' in item).toBe(false);
    expect(JSON.stringify(item)).not.toContain(TOKEN);
  });
});

describe('sanitizeResourceResponse 显式空 token 的 vault 清理', () => {
  function rawResource(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { id: 66, slug: 'rules-resource', accessToken: TOKEN, ...overrides };
  }

  function sanitizeResource(resource: Record<string, unknown>): ResourceResponse {
    return sanitizeResourceResponse({ resource } as unknown as ResourceResponse);
  }

  it('显式空 token 删除资源 vault 键，受保护判定变为 false', () => {
    secretVault.set(resourceSecretKey(66), TOKEN);

    const response = sanitizeResource(rawResource({ accessToken: '' }));

    expect(secretVault.has(resourceSecretKey(66))).toBe(false);
    expect(secretVault.get(resourceSecretKey(66))).toBeNull();
    expect(response.resource).not.toHaveProperty('accessToken');
    expect(response.resource.stats?.hasAccessToken).toBe(false);
    expect(JSON.stringify(response)).not.toContain(TOKEN);
  });

  it('响应字段缺失时保留资源 vault 键', () => {
    const resource = rawResource();
    delete resource.accessToken;
    secretVault.set(resourceSecretKey(66), TOKEN);

    const response = sanitizeResource(resource);

    expect(secretVault.get(resourceSecretKey(66))).toBe(TOKEN);
    expect(response.resource).not.toHaveProperty('accessToken');
    expect(JSON.stringify(response)).not.toContain(TOKEN);
  });
});

/*
 * P3-2：资源响应也写非敏感 hasAccessToken 标记。路由往返命中 Query 缓存、
 * secretVault 已清空时，编辑器仍能识别“有访问密钥”，不会错误复制公开地址。
 */
describe('sanitizeResource 非敏感密钥标记（P3-2）', () => {
  function rawResource(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 66,
      slug: 'rules-resource',
      publicPath: '/rules/proxy/rules-resource.list',
      stats: { bytes: 10, lines: 2 },
      accessToken: TOKEN,
      ...overrides,
    };
  }

  it('带 token 时缓存对象只有布尔标记，明文 token 只进 vault', () => {
    const response = sanitizeResourceResponse({
      resource: rawResource(),
    } as unknown as ResourceResponse);

    expect(response.resource.stats.hasAccessToken).toBe(true);
    expect(response.resource.stats.bytes).toBe(10);
    expect(secretVault.get(resourceSecretKey(66))).toBe(TOKEN);
    expect('accessToken' in response.resource).toBe(false);
    expect(JSON.stringify(response)).not.toContain(TOKEN);
  });

  it('vault 清空（模拟路由离开）后，标记仍判定为有密钥', () => {
    const response = sanitizeResourceResponse({
      resource: rawResource(),
    } as unknown as ResourceResponse);

    secretVault.clear();
    expect(secretVault.has(resourceSecretKey(66))).toBe(false);
    expect(response.resource.stats.hasAccessToken).toBe(true);
  });

  it('列表响应逐条标记，无 token 的条目为 false', () => {
    const response = sanitizeResourceList({
      items: [rawResource({ id: 66 }), rawResource({ id: 67, accessToken: '' })],
    } as unknown as ResourceListResponse);

    expect(response.items.map((item) => item.stats.hasAccessToken)).toEqual([true, false]);
    expect(JSON.stringify(response)).not.toContain(TOKEN);
  });

  it('响应字段缺失时不覆盖缓存中的既有标记', () => {
    const resource = rawResource();
    delete resource.accessToken;

    const response = sanitizeResourceResponse({
      resource,
    } as unknown as ResourceResponse);

    expect(response.resource.stats).toEqual({ bytes: 10, lines: 2 });
    expect(response.resource.stats.hasAccessToken).toBeUndefined();
  });
});

describe('sanitizeAggregateResponse 非 profile 密钥标记（N4-f）', () => {
  it('详情响应同样只保留布尔标记', () => {
    const response = sanitizeAggregateResponse({
      aggregate: rawAggregate({ id: 88, accessToken: TOKEN }),
    } as unknown as AggregateResponse);

    const item = response.aggregate as Aggregate;
    expect(item.stats.hasAccessToken).toBe(true);
    expect('accessToken' in item).toBe(false);
    expect(secretVault.get(aggregateSecretKey(88))).toBe(TOKEN);
  });

  it('profile 既有 hasAccessToken 与其它 stats 字段保持不变', () => {
    const profile = rawAggregate({
      id: 89,
      kind: 'profile',
      config: {},
      stats: { hasAccessToken: true, subscriptions: 2, rules: 1 },
      accessToken: '',
    });
    const response = sanitizeAggregateResponse({
      aggregate: profile,
    } as unknown as AggregateResponse);

    expect(response.aggregate.stats).toEqual({
      hasAccessToken: true,
      subscriptions: 2,
      rules: 1,
    });
  });
});
