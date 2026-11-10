import { afterEach, describe, expect, it } from 'vitest';
import type { Aggregate } from '@/lib/api-types';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import {
  aggregateMatches,
  aggregateMeta,
  aggregateUrl,
  buildAggregatePayload,
  createAggregateForm,
  defaultBudget,
  generateAccessToken,
  maskTokenUrl,
  validateAggregateForm,
  withToken,
} from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';

afterEach(() => {
  secretVault.clear();
});

function aggregate(overrides: Partial<Aggregate> = {}): Aggregate {
  return {
    id: 7,
    slug: 'team-main',
    name: '团队主订阅',
    kind: 'substore',
    collection: 'default',
    config: {},
    ruleIds: [],
    rulePolicies: {},
    options: {},
    enabled: true,
    hidden: false,
    revision: 3,
    cachedAt: '2026-11-11T00:00:00.000Z',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-10T00:00:00.000Z',
    subscriptions: ['主力节点', '备用节点'],
    publicPath: '/sub/team-main',
    stats: { hasAccessToken: true },
    ...overrides,
  };
}

describe('aggregateMatches', () => {
  it('matches all filters and search across name, slug and subscriptions', () => {
    const item = aggregate();
    expect(aggregateMatches(item, 'all', '')).toBe(true);
    expect(aggregateMatches(item, 'substore', '团队')).toBe(true);
    expect(aggregateMatches(item, 'substore', '备用')).toBe(true);
    expect(aggregateMatches(item, 'substore', 'team-main')).toBe(true);
    expect(aggregateMatches(item, 'rules', '')).toBe(false);
    expect(aggregateMatches(item, 'mcp', '')).toBe(false);
    expect(aggregateMatches(item, 'all', '不存在')).toBe(false);
  });

  it('treats empty search as no keyword', () => {
    expect(aggregateMatches(aggregate({ kind: 'ai' }), 'ai', '   ')).toBe(true);
  });
});

describe('buildAggregatePayload', () => {
  it('keeps the token when tokenKind is keep and includes the revision', () => {
    const form = createAggregateForm(aggregate());
    form.name = '  新名字  ';
    const payload = buildAggregatePayload(form, aggregate());
    expect(payload.name).toBe('新名字');
    expect(payload.slug).toBe('team-main');
    expect(payload.revision).toBe(3);
    expect(payload).not.toHaveProperty('accessToken');
    expect(payload.subscriptions).toEqual(['主力节点', '备用节点']);
  });

  it('sends an explicit empty token for clearing', () => {
    const form = createAggregateForm(aggregate());
    form.tokenKind = 'clear';
    expect(buildAggregatePayload(form, aggregate()).accessToken).toBe('');
  });

  it('sends the new token only when set', () => {
    const form = createAggregateForm(aggregate());
    form.tokenKind = 'set';
    form.tokenValue = 'new-secret-token';
    expect(buildAggregatePayload(form, aggregate()).accessToken).toBe('new-secret-token');
  });

  it('omits accessToken while typing an empty new token', () => {
    const form = createAggregateForm(aggregate());
    form.tokenKind = 'set';
    form.tokenValue = '';
    expect(buildAggregatePayload(form, aggregate())).not.toHaveProperty('accessToken');
  });

  it('builds rules fields and Ai budget config', () => {
    const rules = createAggregateForm(aggregate({ kind: 'rules', ruleIds: [1, 2] }));
    const rulesPayload = buildAggregatePayload(rules, aggregate({ kind: 'rules' }));
    expect(rulesPayload.ruleIds).toEqual([1, 2]);
    expect(rulesPayload.rulePolicies).toEqual({});

    const ai = createAggregateForm(
      aggregate({
        kind: 'ai',
        config: { modelIds: [10], modelWeights: { 10: 20 }, strategy: 'weighted' },
      }),
    );
    ai.name = 'AI 网关';
    ai.budget = { ...defaultBudget(), enabled: true, dailyTokens: '1000' };
    const config = buildAggregatePayload(ai, aggregate({ kind: 'ai' })).config as Record<
      string,
      unknown
    >;
    expect(config.modelIds).toEqual([10]);
    expect(config.modelWeights).toEqual({ 10: 20 });
    expect(config.budget).toMatchObject({ enabled: true, dailyTokens: 1000 });
  });
});

describe('validateAggregateForm', () => {
  it('rejects empty names and substore without subscriptions', () => {
    const form = createAggregateForm();
    form.name = '  ';
    expect(validateAggregateForm(form)).toContain('名称不能为空');
    form.name = '合法名称';
    form.subscriptions = [];
    expect(validateAggregateForm(form)).toContain('请至少选择一个代理订阅');
  });

  it('enforces token length and generated tokens', () => {
    const form = createAggregateForm();
    form.name = '订阅';
    form.subscriptions = ['a'];
    form.tokenKind = 'set';
    form.tokenValue = '123';
    expect(validateAggregateForm(form)).toContain('访问密钥至少需要 6 个字符');
    expect(generateAccessToken()).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('validates AI model weights and at least one model', () => {
    const form = createAggregateForm(aggregate({ kind: 'ai' }));
    form.name = 'AI';
    form.kind = 'ai';
    form.aiModelIds = [1];
    form.aiWeights = { 1: '0' };
    expect(validateAggregateForm(form)).toContain('模型权重必须是 1–100 的整数');
    form.aiModelIds = [];
    expect(validateAggregateForm(form)).toContain('请至少选择一个 AI 模型');
  });

  it('requires a TVBox source or resource', () => {
    const form = createAggregateForm(aggregate({ kind: 'tvbox' }));
    form.name = 'TVBox';
    form.kind = 'tvbox';
    form.tvboxSources = [{ name: '源', url: '', enabled: true }];
    const errors = validateAggregateForm(form);
    expect(errors).toContain('请至少启用一个 TVBox 源或勾选一个 TVBox 资源');
    expect(errors).toContain('源「源」缺少 URL');
  });
});

describe('validateAggregateForm 密钥开关（D-1）', () => {
  it('开关开启但无已存密钥且未填新密钥时阻止保存', () => {
    const form = createAggregateForm();
    form.name = '订阅';
    form.subscriptions = ['a'];
    form.tokenEnabled = true;
    form.tokenKind = 'keep';
    const missing = '已启用访问密钥，请填写密钥或关闭开关';
    expect(validateAggregateForm(form)).toContain(missing);
    expect(validateAggregateForm(form, aggregate({ stats: { hasAccessToken: false } }))).toContain(
      missing,
    );
    expect(validateAggregateForm(form, aggregate())).not.toContain(missing);
    form.tokenKind = 'set';
    form.tokenValue = 'new-secret';
    expect(validateAggregateForm(form)).not.toContain(missing);
  });

  it('AI 网关与整包配置由服务端生成密钥，允许留空', () => {
    const existing = aggregate({ kind: 'ai', stats: { hasAccessToken: false }, config: {} });
    const form = createAggregateForm(existing);
    form.name = 'AI';
    form.aiModelIds = [1];
    form.tokenEnabled = true;
    form.tokenKind = 'keep';
    expect(validateAggregateForm(form, existing)).not.toContain(
      '已启用访问密钥，请填写密钥或关闭开关',
    );
  });
});

describe('validateAggregateForm 密钥 trim（N1）', () => {
  it('已有已存密钥时纯空白的新密钥仍被阻断且不会清空 token', () => {
    const existing = aggregate();
    const form = createAggregateForm(existing);
    form.tokenKind = 'set';
    form.tokenValue = '      ';
    const errors = validateAggregateForm(form, existing);
    expect(errors).toContain('已启用访问密钥，请填写密钥或关闭开关');
    expect(errors).toContain('访问密钥至少需要 6 个字符');
    expect(buildAggregatePayload(form, existing)).not.toHaveProperty('accessToken');
  });

  it('有效新密钥提交前 trim，校验无错误', () => {
    const existing = aggregate();
    const form = createAggregateForm(existing);
    form.tokenKind = 'set';
    form.tokenValue = '  new-secret  ';
    expect(validateAggregateForm(form, existing)).toEqual([]);
    expect(buildAggregatePayload(form, existing).accessToken).toBe('new-secret');
  });

  it('AI 网关/整包允许 set 空白并由服务端自动生成', () => {
    const existing = aggregate({ kind: 'ai', stats: { hasAccessToken: false }, config: {} });
    const form = createAggregateForm(existing);
    form.name = 'AI';
    form.aiModelIds = [1];
    form.tokenKind = 'set';
    form.tokenValue = '   ';
    expect(validateAggregateForm(form, existing)).toEqual([]);
    expect(buildAggregatePayload(form, existing)).not.toHaveProperty('accessToken');
  });
});

describe('聚合已有访问密钥判定（N4）', () => {
  it('非 profile 聚合 stats 无标记但 vault 有密钥时表单开关为开', () => {
    const existing = aggregate({ id: 91, kind: 'rules', ruleIds: [1], stats: {} });
    secretVault.set(aggregateSecretKey(91), 'stored-secret');
    expect(aggregateHasStoredToken(existing)).toBe(true);
    const form = createAggregateForm(existing);
    expect(form.tokenEnabled).toBe(true);
    form.name = '规则聚合';
    expect(validateAggregateForm(form, existing)).not.toContain(
      '已启用访问密钥，请填写密钥或关闭开关',
    );
  });

  it('stats 已标记或 vault 有值任一成立即视为受保护，都没有则为未启用', () => {
    expect(aggregateHasStoredToken(aggregate({ id: 94, stats: { hasAccessToken: true } }))).toBe(
      true,
    );
    expect(aggregateHasStoredToken(aggregate({ id: 95, stats: { hasAccessToken: false } }))).toBe(
      false,
    );
    expect(aggregateHasStoredToken(null)).toBe(false);
    secretVault.set(aggregateSecretKey(95), 'stored-secret');
    expect(aggregateHasStoredToken(aggregate({ id: 95, stats: { hasAccessToken: false } }))).toBe(
      true,
    );
  });

  it('vault 无密钥且 stats 无标记时，打开开关但不填新密钥仍阻止保存', () => {
    const existing = aggregate({ id: 92, stats: {} });
    const form = createAggregateForm(existing);
    expect(form.tokenEnabled).toBe(false);
    form.tokenEnabled = true;
    expect(validateAggregateForm(form, existing)).toContain('已启用访问密钥，请填写密钥或关闭开关');
  });

  it('vault 有密钥时纯空白新密钥仍阻断且 payload 不含 accessToken（N1 回归）', () => {
    const existing = aggregate({
      id: 93,
      kind: 'book_source',
      stats: {},
      config: { mode: 'all' },
    });
    secretVault.set(aggregateSecretKey(93), 'stored-secret');
    const form = createAggregateForm(existing);
    form.tokenKind = 'set';
    form.tokenValue = '      ';
    const errors = validateAggregateForm(form, existing);
    expect(errors).toContain('已启用访问密钥，请填写密钥或关闭开关');
    expect(errors).toContain('访问密钥至少需要 6 个字符');
    expect(buildAggregatePayload(form, existing)).not.toHaveProperty('accessToken');
  });
});

describe('links and metadata', () => {
  it('builds absolute public URLs and never exposes a token by default', () => {
    expect(aggregateUrl('/sub/team-main')).toBe(`${window.location.origin}/sub/team-main`);
    expect(aggregateUrl('https://cdn.example.com/a')).toBe('https://cdn.example.com/a');
    expect(maskTokenUrl('https://x.test/a?token=secret&x=1')).not.toContain('secret');
  });

  it('adds a token only when explicitly passed', () => {
    expect(withToken('https://x.test/a', 'tok')).toContain('token=tok');
    expect(withToken('https://x.test/a', '')).toBe('https://x.test/a');
  });

  it('describes cached tvbox metadata without inventing fields', () => {
    expect(aggregateMeta(aggregate({ kind: 'tvbox', cachedAt: '2026-11-11T00:00:00Z' }))).toContain(
      '缓存正常',
    );
    expect(aggregateMeta(aggregate({ kind: 'tvbox', cachedAt: '' }))).toContain('待刷新');
  });
});
