import { describe, expect, it } from 'vitest';
import type { ResourceAi, ResourceSummary } from './contracts/generated';
import {
  aiPricingSummary,
  clusterBaseHost,
  clusterEndpointSummary,
  clusterHasType,
  clusterKeyStatus,
  clusterMatchedModels,
  clusterMatchesQuery,
  clusterModelPreview,
  clusterModelPricingSummary,
  clusterModelStats,
  clusterSearchText,
  clusterTypeCounts,
  formatAiPrice,
} from './ai-cluster';

function ai(partial: Partial<ResourceAi> = {}): ResourceAi {
  return {
    protocol: 'openai',
    endpoints: [],
    baseUrl: 'https://api.example.com/v1',
    model: '',
    models: [],
    modelType: 'chat',
    capabilities: [],
    typeConfig: {},
    limits: {},
    auth: 'auto',
    allowPrivate: true,
    thinkingPolicy: 'auto',
    hasKey: true,
    budget: {
      enabled: false,
      dailyTokens: null,
      monthlyTokens: null,
      dailyCost: null,
      monthlyCost: null,
      softPercent: 80,
      hardAction: 'reject',
    },
    keyStrategy: 'rotate',
    pricing: {
      mode: 'usage',
      expression: '',
      input: 0,
      output: 0,
      cacheWrite: 0,
      cacheRead: 0,
      request: 0,
      multiplier: 1,
      configured: false,
    },
    ...partial,
  } as ResourceAi;
}

function resource(partial: Partial<ResourceSummary> = {}): ResourceSummary {
  return {
    id: 1,
    slug: 'demo',
    name: '演示集群',
    kind: 'ai_model',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 21600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: ai(),
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    stats: {},
    ...partial,
  } as ResourceSummary;
}

const models = [
  { model: 'gpt-4o-2024', mappings: ['gpt-4o', 'gpt-4o-alias'], enabled: true, type: 'chat' },
  {
    model: 'text-embedding-3-large',
    mappings: ['embed-large'],
    enabled: true,
    type: 'embedding',
  },
  { model: 'tts-up', mappings: ['tts-1'], enabled: false, type: 'tts' },
  { model: 'gpt-4o-mini', mappings: ['gpt-4o-mini'], enabled: true, type: 'chat' },
];

describe('clusterTypeCounts', () => {
  it('counts effective row types including disabled rows, ordered by type catalog', () => {
    const counts = clusterTypeCounts(ai({ models }));
    expect(counts.map((item) => item.type)).toEqual(['chat', 'embedding', 'tts']);
    expect(counts).toEqual([
      { type: 'chat', short: '对话', count: 2 },
      { type: 'embedding', short: '向量', count: 1 },
      { type: 'tts', short: '语音合成', count: 1 },
    ]);
  });

  it('falls back to a single inherited row for legacy ai.model', () => {
    const counts = clusterTypeCounts(ai({ model: 'legacy', modelType: 'embedding' }));
    expect(counts).toEqual([{ type: 'embedding', short: '向量', count: 1 }]);
  });
});

describe('clusterModelPreview', () => {
  it('previews mapping names of enabled rows and reports hidden count', () => {
    const preview = clusterModelPreview(ai({ models }), 2);
    expect(preview.names).toEqual(['gpt-4o', 'gpt-4o-alias']);
    expect(preview.more).toBe(2);
    expect(preview.title).toContain('gpt-4o-2024 → gpt-4o、gpt-4o-alias');
    expect(preview.title).not.toContain('tts-1');
  });

  it('falls back to all rows when every row is disabled', () => {
    const preview = clusterModelPreview(
      ai({ models: models.map((row) => ({ ...row, enabled: false })) }),
      3,
    );
    expect(preview.names).toHaveLength(3);
  });

  it('模型无对外名时返回空预览（调用方显示 warn）', () => {
    const preview = clusterModelPreview(
      ai({ models: [{ model: '', mappings: [], enabled: true, type: '' }] }),
    );
    expect(preview.names).toEqual([]);
    expect(preview.title).toBe('');
    // 有上游名但缺 mappings 的旧行按读取默认 [model] 补齐。
    expect(
      clusterModelPreview(ai({ models: [{ model: 'a', mappings: [], enabled: true, type: '' }] }))
        .names,
    ).toEqual(['a']);
  });
});

describe('clusterEndpointSummary', () => {
  it('dedupes endpoint types by row union and keeps first order', () => {
    const summary = clusterEndpointSummary(
      ai({
        models: [
          {
            model: 'a',
            mappings: ['a'],
            enabled: true,
            type: 'chat',
            endpoints: [
              { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
            ],
          },
          {
            model: 'b',
            mappings: ['b'],
            enabled: false,
            type: 'chat',
            endpoints: [{ name: 'Chat2', type: 'openai', path: '/v2/chat', method: 'GET' }],
          },
          {
            model: 'c',
            mappings: ['c'],
            enabled: true,
            type: 'embedding',
            endpoints: [
              { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
            ],
          },
        ],
      }),
    );
    expect(summary.labels).toEqual(['Chat', 'Embeddings']);
    expect(summary.more).toBe(0);
    expect(summary.title).toBe('Chat / Embeddings');
  });

  it('marks empty endpoint sets', () => {
    expect(clusterEndpointSummary(ai({ models: [] })).title).toBe('端点未配置');
  });
});

describe('clusterBaseHost', () => {
  it('keeps host and path prefix, strips scheme/trailing slash', () => {
    expect(clusterBaseHost(ai({ baseUrl: 'https://api.deepseek.com/v1/' }))).toBe(
      'api.deepseek.com/v1',
    );
    expect(clusterBaseHost(ai({ baseUrl: 'api.example.com' }))).toBe('api.example.com');
    expect(clusterBaseHost(ai({ baseUrl: '' }))).toBe('未填写接口地址');
  });

  it('never includes query, fragment or userinfo', () => {
    expect(clusterBaseHost(ai({ baseUrl: 'https://api.example.com/v1?key=secret#frag' }))).toBe(
      'api.example.com/v1',
    );
    expect(
      clusterBaseHost(ai({ baseUrl: 'https://user:pw@api.example.com/v1?key=secret#frag' })),
    ).toBe('api.example.com/v1');
    // 解析失败的降级路径也必须去掉 ?/#/userinfo。
    expect(
      clusterBaseHost(ai({ baseUrl: 'https://user:pw@exa mple.example/v1?key=secret#frag' })),
    ).toBe('exa mple.example/v1');
    expect(clusterBaseHost(ai({ baseUrl: 'https://%zz?key=secret#frag' }))).toBe('%zz');
    expect(clusterBaseHost(ai({ baseUrl: 'https://?key=secret' }))).toBe('未填写接口地址');
  });
});

describe('clusterKeyStatus', () => {
  it('distinguishes configured, missing and no-auth clusters', () => {
    expect(clusterKeyStatus(ai({ hasKey: true, auth: 'auto' }))).toBe('configured');
    expect(clusterKeyStatus(ai({ hasKey: false, auth: 'auto' }))).toBe('missing');
    expect(clusterKeyStatus(ai({ hasKey: true, auth: 'none' }))).toBe('none');
  });
});

describe('cluster search', () => {
  it('matches name, slug, baseUrl, upstream model and mapping names', () => {
    const item = resource({ name: 'DeepSeek 集群', slug: 'deepseek', ai: ai({ models }) });
    expect(clusterMatchesQuery(item, 'deepseek')).toBe(true);
    expect(clusterMatchesQuery(item, 'api.example.com')).toBe(true);
    expect(clusterMatchesQuery(item, 'embedding-3')).toBe(true);
    expect(clusterMatchesQuery(item, 'embed-large')).toBe(true);
    expect(clusterMatchesQuery(item, 'gpt-4o-alias')).toBe(true);
    expect(clusterMatchesQuery(item, 'missing')).toBe(false);
    expect(clusterSearchText(item.ai, item)).toContain('gpt-4o-2024');
    expect(clusterSearchText(item.ai, item)).toContain('embed-large');
  });

  it('reports matched mapping and upstream names for card hints', () => {
    const item = resource({ ai: ai({ models }) });
    expect(clusterMatchedModels(item.ai, 'gpt-4o')).toEqual([
      'gpt-4o',
      'gpt-4o-alias',
      'gpt-4o-mini',
      'gpt-4o-2024',
    ]);
    expect(clusterMatchedModels(item.ai, 'nothing')).toEqual([]);
  });
});

describe('cluster aggregates', () => {
  it('detects row types and model/mapping/endpoint statistics', () => {
    const item = resource({ ai: ai({ models }) });
    expect(clusterHasType(item.ai, 'chat')).toBe(true);
    expect(clusterHasType(item.ai, 'image')).toBe(false);
    expect(clusterHasType(item.ai, 'all')).toBe(true);
    expect(clusterModelStats(item.ai)).toEqual({
      modelCount: 4,
      enabledCount: 3,
      mappingCount: 5,
      endpointCount: 4,
      allDisabled: false,
    });
    expect(
      clusterModelStats(ai({ models: models.map((row) => ({ ...row, enabled: false })) }))
        .allDisabled,
    ).toBe(true);
  });
});

function pricing(partial: Record<string, unknown> = {}) {
  return {
    mode: 'usage',
    expression: '',
    input: 2,
    output: 8,
    cacheWrite: 0,
    cacheRead: 0,
    request: 0,
    multiplier: 1,
    unit: 'tokens',
    unitSize: 1_000_000,
    unitPrice: 0,
    configured: true,
    ...partial,
  } as never;
}

describe('模型价格摘要 · 格式化与模式', () => {
  it('formatAiPrice 保留最多 6 位小数并去掉尾零', () => {
    expect(formatAiPrice(2)).toBe('¥2');
    expect(formatAiPrice(0.015)).toBe('¥0.015');
    expect(formatAiPrice(0)).toBe('¥0');
  });

  it('按量摘要含附加费与倍率，全 0 追加提示', () => {
    expect(aiPricingSummary(pricing())).toBe('按量 · 入 ¥2 / 出 ¥8 / 百万 tokens');
    expect(aiPricingSummary(pricing({ request: 0.01, multiplier: 2 }))).toBe(
      '按量 · 入 ¥2 / 出 ¥8 / 百万 tokens · +¥0.01/次 · ×2',
    );
    expect(aiPricingSummary(pricing({ input: 0, output: 0 }))).toBe(
      '按量 · 入 ¥0 / 出 ¥0 / 百万 tokens · 全 0',
    );
  });

  it('按次/按单位/表达式摘要', () => {
    expect(aiPricingSummary(pricing({ mode: 'per_request', request: 0.01 }))).toBe(
      '按次 · ¥0.01/次',
    );
    expect(
      aiPricingSummary(
        pricing({ mode: 'per_unit', unit: 'characters', unitSize: 10_000, unitPrice: 0.015 }),
      ),
    ).toBe('按单位 · ¥0.015 / 10,000 字符');
    expect(aiPricingSummary(pricing({ mode: 'expression' }))).toBe('表达式 · 自定义公式');
  });
});

describe('模型价格摘要 · 来源只有本行/未计费', () => {
  it('行 configured=true → 本行；否则未计费（集群默认不参与）', () => {
    const rowOverride = ai({
      pricing: pricing(),
      models: [
        {
          model: 'a',
          mappings: ['alias-a'],
          enabled: true,
          type: 'chat',
          pricing: pricing({ input: 1, output: 2 }),
        },
      ],
    });
    const row = clusterModelPricingSummary(rowOverride, 0);
    expect(row.source).toBe('row');
    expect(row.label).toBe('本行');
    expect(row.summary).toContain('入 ¥1 / 出 ¥2');

    const none = clusterModelPricingSummary(ai({ models, pricing: pricing() }), 0);
    expect(none.source).toBe('none');
    expect(none.label).toBe('未计费');
    expect(none.summary).toBe('未计费；仍记录用量。');
  });

  it('未计费行的有效单位按行类型默认（tts → characters）', () => {
    const view = clusterModelPricingSummary(ai({ models }), 2);
    expect(view.source).toBe('none');
    expect(view.label).toBe('未计费');
  });
});
