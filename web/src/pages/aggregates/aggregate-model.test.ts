import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Aggregate, AiModelEntry, Resource } from '@/pages/aggregates/aggregate-types';
import {
  aggregateDeleteDescription,
  aggregateMatches,
  aggregateMeta,
  aggregateModelOptionMeta,
  aggregateSelectedModelMeta,
  buildAggregatePayload,
  bookSourceMemberCount,
  createAggregateForm,
  defaultBudget,
  defaultCreateKind,
  fileFieldErrors,
  fileFormatOf,
  generateAccessToken,
  generateSkAccessToken,
  isSingleModelResource,
  modelDetailText,
  modelListTitle,
  modelTypeOf,
  tvboxMemberStats,
  validateAggregateForm,
  type AiTargetForm,
} from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';
import { endOfLocalDay, localDateValue } from './aggregate-expiry-model';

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
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-10T00:00:00.000Z',
    subscriptions: ['主力节点', '备用节点'],
    publicPath: '/sub/team-main',
    hasAccessToken: true,
    stats: { hasAccessToken: true },
    ...overrides,
  };
}

function expectLocalEndOfDay(expiresAt: unknown): void {
  const end = new Date(expiresAt as string);
  expect([
    end.getFullYear(),
    end.getMonth(),
    end.getDate(),
    end.getHours(),
    end.getMinutes(),
    end.getSeconds(),
    end.getMilliseconds(),
  ]).toEqual([2026, 11, 30, 23, 59, 59, 999]);
}

function aiTarget(overrides: Partial<AiTargetForm> = {}): AiTargetForm {
  return {
    resourceId: 61,
    model: 'chat-a',
    type: 'chat',
    mapping: 'chat-a',
    priority: '10',
    weight: '10',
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
    expect(payload).not.toHaveProperty('revision');
    expect(payload).not.toHaveProperty('accessToken');
    expect(payload.subscriptions).toEqual(['主力节点', '备用节点']);
  });

  it('does not submit accessToken when editing an aggregate', () => {
    const form = createAggregateForm(aggregate());
    form.tokenKind = 'clear';
    expect(buildAggregatePayload(form, aggregate())).not.toHaveProperty('accessToken');
  });

  it('submits the first key only when creating an aggregate', () => {
    const existing = createAggregateForm(aggregate());
    existing.tokenKind = 'set';
    existing.tokenValue = 'new-secret-token-1';
    expect(buildAggregatePayload(existing, aggregate())).not.toHaveProperty('accessToken');

    const created = createAggregateForm(null, 'substore');
    created.name = '新订阅';
    created.tokenKind = 'set';
    created.tokenValue = 'new-secret-token-1';
    expect(buildAggregatePayload(created)).toMatchObject({
      accessToken: 'new-secret-token-1',
    });
  });

  it('omits accessToken while creating without a custom first key', () => {
    const form = createAggregateForm(null, 'substore');
    form.name = '新订阅';
    form.tokenKind = 'set';
    form.tokenValue = '';
    expect(buildAggregatePayload(form)).not.toHaveProperty('accessToken');
  });

  it('builds rules fields', () => {
    const rules = createAggregateForm(aggregate({ kind: 'rules', ruleIds: [1, 2] }));
    const rulesPayload = buildAggregatePayload(rules, aggregate({ kind: 'rules' }));
    expect(rulesPayload.ruleIds).toEqual([1, 2]);
    // 3.0 契约不接受 rulePolicies；策略由服务端按资源派生。
    expect(rulesPayload).not.toHaveProperty('rulePolicies');
  });
});

const nodeDropDefaults = { enabled: false, minCount: '5', minPercent: '20', cooldownHours: '6' };

describe('节点骤降通知表单与载荷（4.9.0）', () => {
  it('新建默认关闭且为 5/20/6', () => {
    expect(createAggregateForm(null, 'substore').nodeDrop).toEqual(nodeDropDefaults);
  });

  it('保存 payload 的 config.nodeDrop 为数字', () => {
    const form = createAggregateForm(null, 'substore');
    form.name = '订阅';
    form.subscriptions = ['a'];
    form.nodeDrop = { enabled: true, minCount: '7', minPercent: '30', cooldownHours: '12' };
    expect(buildAggregatePayload(form).config).toEqual({
      nodeDrop: { enabled: true, minCount: 7, minPercent: 30, cooldownHours: 12 },
      fullConfig: { templates: {} },
    });
  });

  it('开启时非法值进入 errors；关闭时不校验且保留数值', () => {
    const form = createAggregateForm(null, 'substore');
    form.name = '订阅';
    form.subscriptions = ['a'];
    form.nodeDrop = { enabled: true, minCount: '0', minPercent: '101', cooldownHours: '1.5' };
    const errors = validateAggregateForm(form);
    expect(errors).toContain('最少减少节点数需为 1–10000 的整数。');
    expect(errors).toContain('最少减少比例需为 1–100% 的整数。');
    expect(errors).toContain('通知冷却需为 1–168 小时的整数。');

    form.nodeDrop.enabled = false;
    expect(validateAggregateForm(form)).toEqual([]);
    const config = buildAggregatePayload(form).config as Record<string, unknown>;
    expect(config.nodeDrop).toEqual({
      enabled: false,
      minCount: 0,
      minPercent: 101,
      cooldownHours: 1.5,
    });
  });
});

describe('节点骤降通知回读（4.9.0）', () => {
  it('回读兼容缺失、非法与字符串形式的已存值', () => {
    expect(createAggregateForm(aggregate({ config: {} })).nodeDrop).toEqual(nodeDropDefaults);

    const invalid = createAggregateForm(
      aggregate({
        config: {
          nodeDrop: { enabled: true, minCount: 0, minPercent: 'x', cooldownHours: 200 },
        },
      }),
    );
    expect(invalid.nodeDrop).toEqual({
      enabled: true,
      minCount: '5',
      minPercent: '20',
      cooldownHours: '6',
    });

    const stored = createAggregateForm(
      aggregate({
        config: {
          nodeDrop: { enabled: 'true', minCount: 10, minPercent: 25, cooldownHours: 12 },
        },
      }),
    );
    expect(stored.nodeDrop).toEqual({
      enabled: false,
      minCount: '10',
      minPercent: '25',
      cooldownHours: '12',
    });
  });
});

describe('AI 聚合载荷（phase 2）', () => {
  it('只写 mode/targets/budget，不写旧键与旧 scene', () => {
    const ai = createAggregateForm(
      aggregate({
        kind: 'ai',
        config: {
          mode: 'regular',
          targets: [{ resourceId: 10, model: 'gpt-x', type: 'chat', priority: 20, weight: 30 }],
          scene: 'chat',
          modelIds: [10],
          modelWeights: { 10: 20 },
          strategy: 'weighted',
        },
      }),
    );
    ai.name = 'AI 聚合';
    ai.budget = { ...defaultBudget(), enabled: true, dailyTokens: '1000' };
    const config = buildAggregatePayload(ai, aggregate({ kind: 'ai' })).config as Record<
      string,
      unknown
    >;
    expect(config.mode).toBe('regular');
    expect(config.targets).toEqual([
      {
        resourceId: 10,
        model: 'gpt-x',
        type: 'chat',
        mapping: '',
        priority: 20,
        weight: 30,
      },
    ]);
    expect(config.scene).toBeUndefined();
    expect(config.budget).toMatchObject({ enabled: true, dailyTokens: 1000 });
    expect(config).not.toHaveProperty('modelIds');
    expect(config).not.toHaveProperty('modelWeights');
    expect(config).not.toHaveProperty('strategy');
    expect(config).not.toHaveProperty('failover');
  });
});

describe('新建聚合访问密钥默认', () => {
  it('所有新建聚合类型默认启用访问密钥并生成 sk- 格式密钥', () => {
    for (const kind of [
      'rules',
      'tvbox',
      'book_source',
      'file',
      'substore',
      'profile',
      'ai',
    ] as const) {
      const form = createAggregateForm(null, kind);
      expect(form.tokenEnabled, kind).toBe(true);
      expect(form.tokenKind, kind).toBe('set');
      expect(form.tokenValue, kind).toMatch(/^sk-[A-Za-z0-9]{48}$/);
    }
  });
});

describe('统一 sk- 访问密钥生成器', () => {
  it('固定 51 位：sk- + 48 位 base62，尾部不含 -/_', () => {
    for (let i = 0; i < 200; i += 1) {
      const token = generateSkAccessToken();
      expect(token).toMatch(/^sk-[A-Za-z0-9]{48}$/);
      expect(token).toHaveLength(51);
      expect(token.slice(3)).not.toMatch(/[-_]/);
    }
  });

  it('200 次生成互不重复', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => generateSkAccessToken()));
    expect(tokens.size).toBe(200);
  });

  it('覆盖 base62 全字符表', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      for (const char of generateSkAccessToken().slice(3)) seen.add(char);
    }
    expect([...seen].sort().join('')).toBe(
      '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
    );
  });

  it('旧 generateAccessToken 仍为订阅内部标识（sub-）的 URL 安全片段', () => {
    const segment = generateAccessToken();
    expect(segment).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(`sub-${segment.slice(0, 16)}`).toMatch(/^sub-[A-Za-z0-9_-]{16}$/);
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
    expect(validateAggregateForm(form)).toContain('访问密钥至少需要 16 个字符');
    // 旧生成器保留给 sub- 内部标识使用，格式不变。
    expect(generateAccessToken()).toMatch(/^[A-Za-z0-9_-]+$/);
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

describe('validateAggregateForm AI 目标（phase 2）', () => {
  it('至少一个、唯一、优先级/权重范围（仅常规）', () => {
    const form = createAggregateForm(aggregate({ kind: 'ai' }));
    form.name = 'AI';
    form.kind = 'ai';
    expect(validateAggregateForm(form)).toContain('请至少添加一个目标');
    form.aiTargets = [aiTarget({ priority: '0', weight: '101' })];
    expect(validateAggregateForm(form)).toEqual([]);
    form.aiMode = 'regular';
    const errors = validateAggregateForm(form);
    expect(errors).toContain('优先级需为 1–100 的整数');
    expect(errors).toContain('权重需为 1–100 的整数');
    form.aiTargets = [aiTarget(), aiTarget()];
    expect(validateAggregateForm(form)).toContain('同一目标不能重复添加');
  });

  it('目标失效阻断并指出序号，停用/无密钥不阻断', () => {
    const form = createAggregateForm(aggregate({ kind: 'ai' }));
    form.name = 'AI';
    form.aiTargets = [aiTarget({ resourceId: 61 })];
    expect(validateAggregateForm(form, null, [])).toContain(
      '目标 #1：资源已删除或不是 AI 模型，保存前请移除或修复',
    );
    const disabled = aiResource(
      63,
      {
        models: [modelEntry({ model: 'chat-a', mappings: ['chat-a'], type: 'chat' })],
      },
      { enabled: false },
    );
    form.aiTargets = [aiTarget({ resourceId: 63 })];
    expect(validateAggregateForm(form, null, [disabled])).toEqual([]);
  });
});

describe('validateAggregateForm 密钥开关（D-1）', () => {
  it('新建聚合开关开启但未填首枚密钥时阻止保存', () => {
    const form = createAggregateForm();
    form.name = '订阅';
    form.subscriptions = ['a'];
    form.tokenEnabled = true;
    form.tokenKind = 'keep';
    const missing = '访问密钥已开启，请填写密钥或关闭开关';
    expect(validateAggregateForm(form)).toContain(missing);
    form.tokenKind = 'set';
    form.tokenValue = 'new-secret-token-1';
    expect(validateAggregateForm(form)).not.toContain(missing);
  });

  it('编辑态密钥由面板管理，保存聚合不校验 accessToken', () => {
    const existing = aggregate({ hasAccessToken: false, stats: {} });
    const form = createAggregateForm(existing);
    form.name = '订阅';
    form.subscriptions = ['a'];
    form.tokenEnabled = true;
    form.tokenKind = 'keep';
    expect(validateAggregateForm(form, existing)).not.toContain(
      '访问密钥已开启，请填写密钥或关闭开关',
    );
  });

  it('AI 聚合与整包配置由服务端生成密钥，允许留空', () => {
    const existing = aggregate({ kind: 'ai', hasAccessToken: false, stats: {}, config: {} });
    const form = createAggregateForm(existing);
    form.name = 'AI';
    form.aiTargets = [aiTarget()];
    form.tokenEnabled = true;
    form.tokenKind = 'keep';
    expect(validateAggregateForm(form, existing)).not.toContain(
      '访问密钥已开启，请填写密钥或关闭开关',
    );
  });
});

describe('validateAggregateForm 密钥 trim（N1）', () => {
  it('编辑态输入纯空白/短密钥都不再阻断保存，也不提交 accessToken', () => {
    const existing = aggregate();
    const form = createAggregateForm(existing);
    form.tokenKind = 'set';
    form.tokenValue = '      ';
    expect(validateAggregateForm(form, existing)).toEqual([]);
    expect(buildAggregatePayload(form, existing)).not.toHaveProperty('accessToken');
  });

  it('新建态有效首枚密钥提交前 trim，校验无错误', () => {
    const form = createAggregateForm(null, 'substore');
    form.name = '订阅';
    form.subscriptions = ['a'];
    form.tokenKind = 'set';
    form.tokenValue = '  new-secret-token-1  ';
    expect(validateAggregateForm(form)).toEqual([]);
    expect(buildAggregatePayload(form).accessToken).toBe('new-secret-token-1');
  });

  it('新建态留空首枚密钥由服务端自动生成', () => {
    const form = createAggregateForm(null, 'substore');
    form.name = '订阅';
    form.subscriptions = ['a'];
    form.tokenKind = 'set';
    form.tokenValue = '   ';
    expect(validateAggregateForm(form)).toEqual([]);
    expect(buildAggregatePayload(form)).not.toHaveProperty('accessToken');
    form.tokenValue = '123';
    expect(validateAggregateForm(form)).toContain('访问密钥至少需要 16 个字符');
  });
});

describe('聚合已有访问密钥判定（N4）', () => {
  it('服务端 hasAccessToken 为真时表单开关为开', () => {
    const existing = aggregate({ id: 91, kind: 'rules', ruleIds: [1], hasAccessToken: true });
    expect(aggregateHasStoredToken(existing)).toBe(true);
    const form = createAggregateForm(existing);
    expect(form.tokenEnabled).toBe(true);
    form.name = '规则聚合';
    expect(validateAggregateForm(form, existing)).not.toContain(
      '访问密钥已开启，请填写密钥或关闭开关',
    );
  });

  it('只有 hasAccessToken 为真才视为受保护', () => {
    expect(aggregateHasStoredToken(aggregate({ id: 94, hasAccessToken: true }))).toBe(true);
    expect(aggregateHasStoredToken(aggregate({ id: 95, hasAccessToken: false }))).toBe(false);
    expect(aggregateHasStoredToken(null)).toBe(false);
  });

  it('编辑态开关状态只用于展示，保存不再按密钥开关阻断', () => {
    const existing = aggregate({ id: 92, hasAccessToken: false });
    const form = createAggregateForm(existing);
    expect(form.tokenEnabled).toBe(false);
    form.tokenEnabled = true;
    expect(validateAggregateForm(form, existing)).not.toContain(
      '访问密钥已开启，请填写密钥或关闭开关',
    );
  });

  it('编辑态 tokenKind 保持 keep，且保存聚合不携带 accessToken（N1 回归）', () => {
    const existing = aggregate({
      id: 93,
      kind: 'book_source',
      hasAccessToken: true,
      config: { mode: 'all' },
    });
    const form = createAggregateForm(existing);
    expect(form.tokenKind).toBe('keep');
    form.tokenKind = 'set';
    form.tokenValue = '      ';
    expect(validateAggregateForm(form, existing)).toEqual([]);
    expect(buildAggregatePayload(form, existing)).not.toHaveProperty('accessToken');
  });
});

describe('links and metadata', () => {
  it('describes tvbox fallback without the removed cache copy', () => {
    const tvbox = aggregate({ kind: 'tvbox' });
    expect(aggregateMeta(tvbox)).toEqual(['0 个源', '0 个资源']);
    expect(aggregateMeta(tvbox)).not.toContain('缓存正常');
  });
});

describe('聚合有效期表单与保存（AC-01）', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('新建默认永久；已保存值回填为自定义 + 本地日期，不换算成快捷项', () => {
    expect(createAggregateForm(null).expiry).toEqual({ preset: 'never', date: '' });
    const saved = aggregate({ expiresAt: '2026-12-30T15:59:59.999Z' });
    const form = createAggregateForm(saved);
    expect(form.expiry.preset).toBe('custom');
    expect(form.expiry.date).toBe(localDateValue(Date.parse(saved.expiresAt as string)));
  });

  it('永久提交 null；快捷按保存时刻 + N 天；自定义按当天结束的绝对 ISO', () => {
    const never = createAggregateForm(aggregate());
    expect(buildAggregatePayload(never, aggregate()).expiresAt).toBeNull();

    const quick = createAggregateForm(aggregate());
    quick.expiry = { preset: '30', date: '' };
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T10:00:00.000Z'));
    const payload = buildAggregatePayload(quick, aggregate());
    expect(payload.expiresAt).toBe('2026-12-30T10:00:00.000Z');
    vi.useRealTimers();

    const custom = createAggregateForm(aggregate());
    custom.expiry = { preset: 'custom', date: '2026-12-30' };
    const customPayload = buildAggregatePayload(custom, aggregate());
    expect(customPayload.expiresAt).toBe(new Date(endOfLocalDay('2026-12-30')!).toISOString());
    // 固定断言本地 23:59:59.999，不写死 UTC 偏移，避免 CI runner 时区不同导致误报。
    expectLocalEndOfDay(customPayload.expiresAt);
  });

  it('不改有效期再次保存时按已保存时刻原样提交，不顺延', () => {
    const existing = aggregate({ expiresAt: '2026-12-30T15:59:59.999Z' });
    const form = createAggregateForm(existing);
    expect(buildAggregatePayload(form, existing).expiresAt).toBe('2026-12-30T15:59:59.999Z');

    // 快捷天数保存出的非“当天结束”时刻同样原样保留（02 §4.1 第 3 步）。
    const quickSaved = '2026-12-30T02:00:00.000Z';
    const quickExisting = aggregate({ expiresAt: quickSaved });
    const quickForm = createAggregateForm(quickExisting);
    expect(quickForm.expiry.preset).toBe('custom');
    expect(buildAggregatePayload(quickForm, quickExisting).expiresAt).toBe(quickSaved);
  });

  it('自定义但日期为空进入校验错误；其余情况不阻断', () => {
    const form = createAggregateForm(aggregate({ kind: 'rules', ruleIds: [1] }));
    form.name = '规则聚合';
    form.expiry = { preset: 'custom', date: '' };
    expect(validateAggregateForm(form, aggregate({ kind: 'rules' }))).toContain('请选择到期日期');
    form.expiry = { preset: '7', date: '' };
    expect(validateAggregateForm(form, aggregate({ kind: 'rules' }))).toEqual([]);
    form.expiry = { preset: 'custom', date: '2020-01-01' };
    expect(validateAggregateForm(form, aggregate({ kind: 'rules' }))).toEqual([]);
  });
});

function modelEntry(partial: Partial<AiModelEntry>): AiModelEntry {
  const model = partial.model ?? 'm';
  return {
    model,
    mappings: [model],
    enabled: true,
    type: '',
    ...partial,
  };
}

function aiResource(
  id: number,
  ai: Record<string, unknown>,
  overrides: Partial<Resource> = {},
): Resource {
  return {
    id,
    slug: `ai-${id}`,
    name: `AI ${id}`,
    kind: 'ai_model',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 0,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 0,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: {
      protocol: 'anthropic',
      endpoints: [],
      baseUrl: '',
      model: '',
      modelType: 'chat',
      capabilities: [],
      typeConfig: {},
      limits: {},
      auth: 'auto',
      allowPrivate: false,
      thinkingPolicy: 'auto',
      hasKey: true,
      budget: {},
      pricing: {},
      ...ai,
    },
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '',
    updatedAt: '',
    publicPath: '',
    stats: {},
    ...overrides,
  } as unknown as Resource;
}

const multiResource = aiResource(61, {
  modelType: 'chat',
  models: [
    modelEntry({
      model: 'chat-a',
      mappings: ['chat-a'],
      type: 'chat',
      endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    }),
    modelEntry({
      model: 'emb-a',
      mappings: ['emb-a'],
      type: 'embedding',
      endpoints: [
        { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
      ],
    }),
  ],
});
const partiallyDisabledResource = aiResource(64, {
  models: [
    modelEntry({ model: 'chat-a', mappings: ['chat-a'], type: 'chat' }),
    modelEntry({ model: 'emb-a', mappings: ['emb-a'], type: 'embedding', enabled: false }),
  ],
});
const fourModelResource = aiResource(65, {
  models: [
    modelEntry({ model: 'm1', mappings: ['m1'], type: 'chat' }),
    modelEntry({ model: 'm2', mappings: ['m2'], type: 'chat', enabled: false }),
    modelEntry({ model: 'm3', mappings: ['m3'], type: 'embedding' }),
    modelEntry({ model: 'm4', mappings: ['m4'], type: 'embedding' }),
  ],
});

describe('AI 多模型聚合派生', () => {
  it('选项 meta：单模型保持旧标签，多模型显示类型/模型数/启用数', () => {
    const legacy = aiResource(63, { model: 'glm-4.6' });
    expect(isSingleModelResource(legacy)).toBe(true);
    expect(aggregateModelOptionMeta(legacy)).toBe('chat · glm-4.6');
    expect(aggregateSelectedModelMeta(legacy)).toBe('chat');

    expect(aggregateModelOptionMeta(multiResource)).toBe('chat / embedding · 2 个模型');
    expect(aggregateSelectedModelMeta(multiResource)).toBe('chat / embedding · 2 个模型');
    expect(aggregateModelOptionMeta(partiallyDisabledResource)).toBe(
      'chat / embedding · 2 个模型（1 启用）',
    );
  });

  it('模型明细最多 3 个 + 等 N 个，含停用标记；title 给全量', () => {
    expect(modelDetailText(fourModelResource)).toBe(
      '模型：m1（chat）、m2（chat，停用）、m3（embedding） 等 4 个',
    );
    expect(modelListTitle(fourModelResource)).toBe(
      '模型：m1（chat）、m2（chat，停用）、m3（embedding）、m4（embedding）',
    );
    expect(modelDetailText(aiResource(66, { model: '', models: [] }))).toBe('未配置模型');
  });

  it('modelTypeOf 使用首个有效类型并回退资源级', () => {
    expect(modelTypeOf(aiResource(67, { model: 'm' }))).toBe('chat');
    expect(
      modelTypeOf(
        aiResource(68, {
          modelType: 'chat',
          models: [modelEntry({ model: 'emb', type: 'embedding' })],
        }),
      ),
    ).toBe('embedding');
    expect(modelTypeOf(aiResource(69, { model: '', modelType: 'embedding' }))).toBe('embedding');
  });
});

describe('AI 聚合表单（phase 2）', () => {
  it('读取新 config 的 mode/targets；旧键与旧 scene 不进入表单', () => {
    const form = createAggregateForm(
      aggregate({
        kind: 'ai',
        config: {
          mode: 'regular',
          targets: [
            { resourceId: 61, model: 'chat-a', type: 'chat', priority: 30, weight: 40 },
            { resourceId: 62, model: 'emb-a', type: 'embedding', priority: 10, weight: 10 },
          ],
          scene: 'speech',
          modelIds: [61],
          strategy: 'first',
          failover: false,
          modelWeights: { 61: 50 },
        },
      }),
    );
    expect(form.aiMode).toBe('regular');
    expect(form).not.toHaveProperty('aiScene');
    expect(form.aiTargets).toEqual([
      { resourceId: 61, model: 'chat-a', type: 'chat', mapping: '', priority: '30', weight: '40' },
      {
        resourceId: 62,
        model: 'emb-a',
        type: 'embedding',
        mapping: '',
        priority: '10',
        weight: '10',
      },
    ]);
  });

  it('缺失/非法 mode 回退 primary_backup；新聚合默认主备且没有 scene', () => {
    const legacy = createAggregateForm(
      aggregate({ kind: 'ai', config: { modelIds: [61], strategy: 'first', scene: 'speech' } }),
    );
    expect(legacy.aiMode).toBe('primary_backup');
    expect(legacy).not.toHaveProperty('aiScene');
    expect(legacy.aiTargets).toEqual([]);
    const created = createAggregateForm(null, 'ai');
    expect(created.aiMode).toBe('primary_backup');
    expect(created).not.toHaveProperty('aiScene');
    expect(created.aiTargets).toEqual([]);
  });
});

function fileResource(
  id: number,
  kind: 'opml' | 'raw',
  overrides: Partial<Resource> = {},
): Resource {
  return {
    id,
    slug: `${kind}-${id}`,
    name: `${kind} 资源 ${id}`,
    kind,
    enabled: true,
    stats: {},
    ...overrides,
  } as unknown as Resource;
}

describe('文件聚合表单与载荷', () => {
  it('创建态默认 OPML，编辑态回读格式并去重保序', () => {
    const form = createAggregateForm(null, 'file');
    expect(form.kind).toBe('file');
    expect(form.fileFormat).toBe('opml');
    expect(form.fileResourceIds).toEqual([]);

    const existing = aggregate({
      kind: 'file',
      publicPath: '/raw/file-7k2m9q1x.txt',
      config: { format: 'raw', resourceIds: [3, 3, 1] },
    });
    const loaded = createAggregateForm(existing);
    expect(loaded.fileFormat).toBe('raw');
    expect(loaded.fileResourceIds).toEqual([3, 1]);
  });

  it('非法格式回退 opml', () => {
    expect(fileFormatOf('raw')).toBe('raw');
    expect(fileFormatOf('opml')).toBe('opml');
    expect(fileFormatOf('yaml')).toBe('opml');
    expect(fileFormatOf(undefined)).toBe('opml');
  });

  it('构建 config：format + 去重保序的 resourceIds，不复用规则 format', () => {
    const form = createAggregateForm(null, 'file');
    form.name = '文件聚合';
    form.fileFormat = 'raw';
    form.fileResourceIds = [5, 2, 5, 9];
    const payload = buildAggregatePayload(form);
    expect(payload.kind).toBe('file');
    expect(payload.config).toEqual({ format: 'raw', resourceIds: [5, 2, 9] });
    expect(payload.config).not.toHaveProperty('ruleIds');
    expect(payload).not.toHaveProperty('ruleIds');
  });

  it('校验空选择、格式非法、已删除与格式不匹配', () => {
    const form = createAggregateForm(null, 'file');
    form.name = '文件聚合';
    expect(validateAggregateForm(form)).toContain('请至少选择一个 OPML 资源');

    form.fileResourceIds = [1];
    expect(validateAggregateForm(form)).toEqual([]);
    expect(validateAggregateForm(form, null, [fileResource(1, 'opml')])).toEqual([]);

    form.fileFormat = 'raw';
    form.fileResourceIds = [];
    expect(validateAggregateForm(form)).toContain('请至少选择一个 raw 资源');
    form.fileResourceIds = [1];
    expect(validateAggregateForm(form, null, [fileResource(1, 'opml')])).toContain(
      '所选资源与当前格式不匹配，请重新选择。',
    );
    expect(validateAggregateForm(form, null, [])).toContain('该资源已删除，保存前请移除。');
    expect(validateAggregateForm(form, null, null)).toEqual([]);

    form.fileFormat = 'x' as never;
    expect(fileFieldErrors(form, null).format).toBe('文件格式无效');
  });
});

describe('文件聚合单资源与未加载资源', () => {
  it('单资源合法；未加载资源时不误判删除', () => {
    const form = createAggregateForm(null, 'file');
    form.name = '单资源';
    form.fileResourceIds = [7];
    expect(fileFieldErrors(form, null)).toEqual({});
    expect(validateAggregateForm(form, null, null)).toEqual([]);
  });
});

describe('文件聚合卡片与默认类型', () => {
  it('OPML 描述含资源数与合并后订阅数，缺 stats 时省略', () => {
    const opml = aggregate({
      kind: 'file',
      config: { format: 'opml', resourceIds: [1, 2] },
      stats: { feeds: 15 },
    });
    expect(aggregateMeta(opml)).toEqual(['OPML', '2 个资源', '合并后 15 个订阅']);
    expect(
      aggregateMeta(
        aggregate({ kind: 'file', config: { format: 'opml', resourceIds: [1, 2] }, stats: {} }),
      ),
    ).toEqual(['OPML', '2 个资源']);
  });

  it('raw 描述含资源数与字节数，缺 stats 时省略', () => {
    const raw = aggregate({
      kind: 'file',
      config: { format: 'raw', resourceIds: [1] },
      stats: { bytes: 3481 },
    });
    expect(aggregateMeta(raw)).toEqual(['raw', '1 个资源', '3.4 KB']);
    expect(
      aggregateMeta(
        aggregate({ kind: 'file', config: { format: 'raw', resourceIds: [1] }, stats: {} }),
      ),
    ).toEqual(['raw', '1 个资源']);
  });

  it('默认新建类型跟随筛选，文件删除文案不含隐藏订阅链接', () => {
    expect(defaultCreateKind('file')).toBe('file');
    expect(defaultCreateKind('rules')).toBe('rules');
    expect(defaultCreateKind('all')).toBe('substore');
    expect(defaultCreateKind('mcp')).toBe('substore');
    expect(aggregateDeleteDescription('file')).toBe(
      '公开链接会立即失效，配置与缓存会被删除，且不可恢复。',
    );
    expect(aggregateDeleteDescription('substore')).toContain('隐藏订阅链接');
  });
});

function tvboxResource(
  id: number,
  stats: Record<string, unknown>,
  overrides: Partial<Resource> = {},
): Resource {
  return {
    id,
    slug: `tvbox-${id}`,
    name: `TVBox 资源 ${id}`,
    kind: 'tvbox_json',
    enabled: true,
    stats,
    ...overrides,
  } as unknown as Resource;
}

function bookSourceResource(
  id: number,
  stats: Record<string, unknown>,
  overrides: Partial<Resource> = {},
): Resource {
  return {
    id,
    slug: `book-${id}`,
    name: `书源资源 ${id}`,
    kind: 'legado_book_source',
    enabled: true,
    stats,
    ...overrides,
  } as unknown as Resource;
}

describe('TVBox 聚合成员统计', () => {
  const tvbox = aggregate({
    kind: 'tvbox',
    config: { customResourceIds: [1, 2, 3] },
    stats: { sources: 0, customResources: 3 },
  });
  const members = [
    tvboxResource(1, { sites: 5, lives: 0 }),
    tvboxResource(2, { sites: 3, lives: 2 }),
    tvboxResource(3, { sites: 9, lives: 1 }, { enabled: false }),
  ];

  it('汇总已启用成员的站点/直播与成员数，描述改为站点/直播/资源', () => {
    expect(tvboxMemberStats(tvbox, members)).toEqual({ resources: 2, sites: 8, lives: 2 });
    expect(aggregateMeta(tvbox, members)).toEqual(['8 个站点', '2 个直播', '2 个资源']);
  });

  it('资源未加载、无成员或无 customResourceIds 时回退旧文案（缓存已移除）', () => {
    const fallback = ['0 个源', '3 个资源'];
    expect(tvboxMemberStats(tvbox, null)).toBeNull();
    expect(tvboxMemberStats(tvbox, [])).toBeNull();
    expect(aggregateMeta(tvbox, null)).toEqual(fallback);
    expect(aggregateMeta(tvbox, [])).toEqual(fallback);
    const noIds = aggregate({ kind: 'tvbox', config: {}, stats: { customResources: 0 } });
    expect(tvboxMemberStats(noIds, members)).toBeNull();
    expect(aggregateMeta(noIds, members)).toEqual(['0 个源', '0 个资源']);
  });

  it('非 TVBox 资源与不存在/停用成员不参与汇总；非 TVBox 聚合返回 null', () => {
    const mixed = [
      tvboxResource(1, { sites: 5, lives: 0 }),
      bookSourceResource(2, { sites: 100 }, { enabled: true }),
    ];
    expect(tvboxMemberStats(tvbox, mixed)).toEqual({ resources: 1, sites: 5, lives: 0 });
    expect(tvboxMemberStats(aggregate({ kind: 'substore' }), members)).toBeNull();
  });
});

describe('书源聚合成员汇总', () => {
  const resources = [
    bookSourceResource(1, { bookSources: 10 }),
    bookSourceResource(2, { bookSources: 7 }),
    bookSourceResource(3, { bookSources: 100 }, { enabled: false }),
  ];

  it('selected 按 resourceIds 汇总已启用书源数', () => {
    const selected = aggregate({
      kind: 'book_source',
      config: { mode: 'selected', resourceIds: [1, 3] },
      stats: { resources: 2 },
    });
    expect(bookSourceMemberCount(selected, resources)).toBe(10);
  });

  it('all 按全部已启用书源资源汇总；资源未加载返回 null', () => {
    const all = aggregate({
      kind: 'book_source',
      config: { mode: 'all' },
      stats: { resources: 3 },
    });
    expect(bookSourceMemberCount(all, resources)).toBe(17);
    expect(bookSourceMemberCount(all, null)).toBeNull();
    expect(bookSourceMemberCount(all, [])).toBe(0);
  });

  it('非书源聚合返回 null', () => {
    expect(bookSourceMemberCount(aggregate({ kind: 'rules' }), resources)).toBeNull();
  });
});

describe('完整配置模板表单回显', () => {
  it('仅 substore 回显模板行，按固定顺序忽略未知键、非字符串与空串', () => {
    const existingSubstore = aggregate({
      kind: 'substore',
      config: {
        fullConfig: {
          templates: {
            quantumultx: 'https://example.com/qx.conf',
            unknown: 'https://example.com/x',
            loon: '',
            mihomo: '/raw/file-a',
          },
        },
      },
    });
    expect(createAggregateForm(existingSubstore).fullConfigTemplates).toEqual([
      { id: 'row-mihomo', client: 'mihomo', url: '/raw/file-a' },
      { id: 'row-quantumultx', client: 'quantumultx', url: 'https://example.com/qx.conf' },
    ]);
    expect(createAggregateForm(aggregate({ config: {} })).fullConfigTemplates).toEqual([]);
    const existingRules = aggregate({
      kind: 'rules',
      ruleIds: [1],
      config: existingSubstore.config,
    });
    expect(createAggregateForm(existingRules).fullConfigTemplates).toEqual([]);
  });
});

describe('完整配置模板载荷', () => {
  it('保存始终提交 fullConfig.templates：trim、丢空行、固定顺序、丢未知键', () => {
    const form = createAggregateForm(null, 'substore');
    form.name = '订阅';
    form.subscriptions = ['a'];
    expect(buildAggregatePayload(form).config).toMatchObject({ fullConfig: { templates: {} } });
    form.fullConfigTemplates = [
      { id: 'r1', client: 'quantumultx', url: '  https://example.com/qx.conf  ' },
      { id: 'r2', client: 'loon', url: '   ' },
      { id: 'r3', client: 'mihomo', url: '/raw/file-a?token=synthetic' },
    ];
    const config = buildAggregatePayload(form).config as {
      fullConfig: { templates: Record<string, string> };
    };
    expect(Object.keys(config.fullConfig.templates)).toEqual(['mihomo', 'quantumultx']);
    expect(config.fullConfig.templates).toEqual({
      mihomo: '/raw/file-a?token=synthetic',
      quantumultx: 'https://example.com/qx.conf',
    });
    const withUnknown = aggregate({
      kind: 'substore',
      config: {
        subscriptions: ['节点'],
        fullConfig: { templates: { clash: 'https://example.com/x', loon: '/raw/file-b' } },
      },
    });
    const loaded = createAggregateForm(withUnknown);
    loaded.name = '订阅';
    expect(buildAggregatePayload(loaded, withUnknown).config).toMatchObject({
      fullConfig: { templates: { loon: '/raw/file-b' } },
    });
  });
});

describe('完整配置模板校验', () => {
  it('非法模板 URL 进入校验错误并用 "{label}：{message}"，空行不报错', () => {
    const form = createAggregateForm(null, 'substore');
    form.name = '订阅';
    form.subscriptions = ['a'];
    form.fullConfigTemplates = [
      { id: 'r1', client: 'mihomo', url: 'ftp://bad.example' },
      { id: 'r2', client: 'loon', url: '   ' },
      { id: 'r3', client: 'quantumultx', url: 'https://example.com/qx.conf' },
    ];
    const errors = validateAggregateForm(form);
    expect(errors).toContain('Clash / mihomo：仅支持 /raw/<slug> 或 http(s):// 地址');
    expect(errors).toHaveLength(1);
    form.fullConfigTemplates = [
      { id: 'r1', client: 'mihomo', url: '/raw/file-a' },
      { id: 'r2', client: 'loon', url: 'https://example.com/loon.conf' },
    ];
    expect(validateAggregateForm(form)).toEqual([]);
  });
});
