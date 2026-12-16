import { describe, expect, it } from 'vitest';
import type { AiModelEntry } from '@/lib/ai-models';
import type { ResourceAi } from '@/lib/contracts/generated';
import type { ResourceView } from '@/lib/contracts/generated';
import {
  budgetFromAi,
  budgetZeroTransitions,
  buildAiPayload,
  buildTestPayload,
  buildUpdatePayload,
  emptyBudgetForm,
  normalizeBaseUrlValue,
  parseOptionalInteger,
  parseOptionalNumber,
  readRowPricing,
  resourceToForm,
} from './form-mapping';
import { emptyRowPricing } from './schema';
import { emptyRowBudget } from '@/lib/ai-model-budget';
import type { AiModelFormValues, AiModelRowValues } from './schema';

function legacyFixture(): ResourceView {
  return {
    id: 7,
    revision: 3,
    name: ' Demo ',
    description: '说明',
    enabled: true,
    ai: {
      protocol: 'anthropic',
      endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      baseUrl: 'https://api.example.com',
      model: 'legacy-model',
      modelType: 'chat',
      capabilities: ['text'],
      typeConfig: { foo: 'bar' },
      limits: {},
      auth: 'auto',
      allowPrivate: false,
      thinkingPolicy: 'auto',
      hasKey: true,
      budget: {
        enabled: true,
        dailyTokens: 100,
        monthlyTokens: null,
        dailyCost: 1.5,
        monthlyCost: null,
        softPercent: 80,
        hardAction: 'reject',
      },
      pricing: {
        mode: 'usage',
        expression: '',
        input: 2,
        output: 8,
        cacheWrite: 0,
        cacheRead: 0,
        request: 0.5,
        multiplier: 2,
        configured: true,
        unit: 'tokens',
        unitSize: 1_000_000,
        unitPrice: 0,
      },
    },
  } as unknown as ResourceView;
}

function multiRows(): AiModelEntry[] {
  return [
    {
      model: 'glm-4.6-upstream',
      mappings: ['glm-4.6', 'glm-4.6-alias'],
      enabled: false,
      type: '',
      endpoints: [{ name: '主端点', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    },
    {
      model: 'text-embedding-3',
      mappings: ['embed'],
      enabled: true,
      type: 'embedding',
      endpoints: [
        { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
      ],
      pricing: {
        configured: true,
        mode: 'per_unit',
        unit: 'characters',
        unitSize: 10_000,
        unitPrice: 0.01,
        multiplier: 1,
      },
    },
  ];
}

function multiFixture(): ResourceView {
  return {
    ...legacyFixture(),
    ai: { ...legacyFixture().ai, models: multiRows(), model: 'glm-4.6' } as ResourceAi,
  } as ResourceView;
}

function formRow(overrides: Partial<AiModelRowValues> = {}): AiModelRowValues {
  return {
    model: 'glm-4.6-upstream',
    mappings: ['glm-4.6'],
    enabled: true,
    type: '',
    pricing: emptyRowPricing(),
    budget: emptyRowBudget(),
    endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    ...overrides,
  };
}

function baseValues(overrides: Partial<AiModelFormValues> = {}): AiModelFormValues {
  return {
    name: 'GPT 主力',
    description: '',
    enabled: true,
    modelType: 'chat',
    baseUrl: 'https://api.example.com',
    models: [formRow()],
    auth: 'auto',
    thinkingPolicy: 'auto',
    ...overrides,
  };
}

describe('resourceToForm', () => {
  it('旧单模型资源回退 1 行 1 映射；旧端点补齐 name；不回填 Key', () => {
    const values = resourceToForm(legacyFixture());
    expect(values.name).toBe(' Demo ');
    expect(values.modelType).toBe('chat');
    expect(values.models).toHaveLength(1);
    expect(values.models[0]).toMatchObject({
      model: 'legacy-model',
      mappings: ['legacy-model'],
      enabled: true,
      type: '',
    });
    expect(values.models[0].endpoints).toEqual([
      { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
    ]);
    // 旧资源级 pricing 不进入表单行价格：未配置=未计费。
    expect(values.models[0].pricing.configured).toBe(false);
    expect(values.models[0].pricing.stored).toBe(false);
  });

  it('多模型行保留 mappings/type/端点/仅行价', () => {
    const values = resourceToForm(multiFixture());
    expect(values.models.map((row) => row.model)).toEqual(['glm-4.6-upstream', 'text-embedding-3']);
    expect(values.models[0].mappings).toEqual(['glm-4.6', 'glm-4.6-alias']);
    expect(values.models[0].type).toBe('');
    expect(values.models[1].type).toBe('embedding');
    expect(values.models[1].pricing).toMatchObject({
      configured: true,
      stored: true,
      mode: 'per_unit',
      unit: 'tokens',
    });
    expect(values.models[0].pricing.configured).toBe(false);
  });

  it('旧端点带 name 保留，缺 name 按短名补齐', () => {
    const fixture = legacyFixture();
    fixture.ai!.endpoints = [
      { name: '自定义', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ] as never;
    expect(resourceToForm(fixture).models[0].endpoints[0].name).toBe('自定义');
    const unnamed = legacyFixture();
    unnamed.ai!.endpoints = [
      { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ] as never;
    expect(resourceToForm(unnamed).models[0].endpoints[0].name).toBe('Chat');
  });

  it('无 models 且无 ai.model 保持 0 行', () => {
    const fixture = legacyFixture();
    fixture.ai!.model = '';
    expect(resourceToForm(fixture).models).toEqual([]);
  });
});

describe('resourceToForm · Thinking 策略', () => {
  it('合法三值原样回读；缺失或非法值回退 auto', () => {
    for (const thinkingPolicy of ['auto', 'always', 'never'] as const) {
      const fixture = legacyFixture();
      fixture.ai!.thinkingPolicy = thinkingPolicy;
      expect(resourceToForm(fixture).thinkingPolicy).toBe(thinkingPolicy);
    }
    const missing = legacyFixture();
    delete missing.ai!.thinkingPolicy;
    expect(resourceToForm(missing).thinkingPolicy).toBe('auto');
    const invalid = legacyFixture();
    (invalid.ai as Record<string, unknown>).thinkingPolicy = 'sometimes';
    expect(resourceToForm(invalid).thinkingPolicy).toBe('auto');
  });
});

describe('resourceToForm · TTS 回读', () => {
  it('TTS 资源回读 typeConfig 白名单，忽略未知与废弃键', () => {
    const fixture = legacyFixture();
    fixture.ai = {
      ...fixture.ai!,
      modelType: 'tts',
      models: [],
      model: '',
      endpoints: [],
      baseUrl: '',
      typeConfig: {
        provider: 'volcengine-v3',
        defaultVoice: ' zh_female_xiaohe_uranus_bigtts ',
        format: 'ogg_opus',
        sampleRate: 24000,
        authMode: 'legacy',
        resourceId: 'seed-tts-2.0',
        protocol: 'http-chunked',
        cluster: 'legacy-cluster',
        apiVersion: '2024-02-15-preview',
        voices: ['old'],
        formats: ['mp3'],
        sampleRates: [16000],
        strictVoices: true,
        speaker: 'old-speaker',
        unknownKey: 'keep-by-server',
      },
    };
    const values = resourceToForm(fixture);
    expect(values.tts).toEqual({
      provider: 'volcengine-v3',
      defaultVoice: ' zh_female_xiaohe_uranus_bigtts ',
      format: 'ogg_opus',
      sampleRate: '24000',
      authMode: 'legacy',
      resourceId: 'seed-tts-2.0',
      protocol: 'http-chunked',
      cluster: 'legacy-cluster',
      apiVersion: '2024-02-15-preview',
    });
    expect(values.tts).not.toHaveProperty('voices');
    expect(values.tts).not.toHaveProperty('speaker');
    expect(values.tts).not.toHaveProperty('unknownKey');
  });
});

describe('resourceToForm · TTS 模型行', () => {
  it('含 TTS 模型行也回读 typeConfig；旧缺失 provider 保留空值', () => {
    const fixture = multiFixture();
    fixture.ai = {
      ...fixture.ai!,
      typeConfig: { provider: 'minimax', format: 'wav', extra: 1 },
      models: [
        {
          model: 'tts-up',
          mappings: ['tts-alias'],
          enabled: true,
          type: 'tts',
          endpoints: [
            { name: 'Speech', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
          ],
        },
      ],
    };
    expect(resourceToForm(fixture).tts).toMatchObject({ provider: 'minimax', format: 'wav' });
    const legacy = legacyFixture();
    legacy.ai = { ...legacy.ai!, modelType: 'tts', models: [], model: '', typeConfig: {} };
    const values = resourceToForm(legacy);
    expect(values.tts).toMatchObject({ provider: '', format: '', defaultVoice: '' });
    expect(resourceToForm(legacyFixture()).tts).toMatchObject({ provider: '', format: '' });
  });
});

describe('readRowPricing', () => {
  it('无行价 = 未计费并带类型默认单位；有行价按行读取', () => {
    expect(readRowPricing(null, 'tts')).toMatchObject({
      configured: false,
      stored: false,
      unit: 'characters',
      unitSize: '10000',
    });
    expect(
      readRowPricing(
        { configured: true, mode: 'per_request', request: 0.01, unit: 'tokens', unitSize: 1 },
        'chat',
      ),
    ).toMatchObject({ configured: true, stored: true, mode: 'per_request', request: '0.01' });
  });

  it('不兼容单位按行类型默认；chat 的 per_unit 归为 usage', () => {
    expect(
      readRowPricing(
        { configured: true, mode: 'per_unit', unit: 'images', unitSize: 1 },
        'embedding',
      ),
    ).toMatchObject({ mode: 'per_unit', unit: 'tokens' });
    expect(readRowPricing({ configured: true, mode: 'per_unit', unit: 'chars' }, 'chat').mode).toBe(
      'usage',
    );
  });
});

describe('buildAiPayload / buildUpdatePayload', () => {
  it('只写连接、models、镜像 model 与预算；body 不含 revision（If-Match 由调用第三参发送）', () => {
    const payload = buildUpdatePayload(baseValues());
    expect(payload).toMatchObject({ name: 'GPT 主力', enabled: true });
    expect(payload).not.toHaveProperty('revision');
    const ai = payload.ai as Record<string, unknown>;
    expect(Object.keys(ai).sort()).toEqual(
      ['auth', 'baseUrl', 'model', 'models', 'thinkingPolicy'].sort(),
    );
    expect(ai.model).toBe('glm-4.6');
    expect(ai.thinkingPolicy).toBe('auto');
    expect(ai).not.toHaveProperty('pricing');
    expect(ai).not.toHaveProperty('capabilities');
    expect(ai).not.toHaveProperty('typeConfig');
    expect(ai).not.toHaveProperty('allowPrivate');
    expect(ai).not.toHaveProperty('modelType');
  });

  it('thinkingPolicy 始终随 ai 提交（含 0 模型与纯 TTS）', () => {
    const never = buildUpdatePayload(baseValues({ thinkingPolicy: 'never' }));
    expect((never.ai as Record<string, unknown>).thinkingPolicy).toBe('never');
    const empty = buildUpdatePayload(baseValues({ models: [], thinkingPolicy: 'always' }));
    expect((empty.ai as Record<string, unknown>).thinkingPolicy).toBe('always');
    const tts = buildUpdatePayload(
      baseValues({
        modelType: 'tts',
        baseUrl: '',
        models: [],
        thinkingPolicy: 'never',
        tts: { provider: 'openai', format: 'mp3' },
      }),
    );
    expect((tts.ai as Record<string, unknown>).thinkingPolicy).toBe('never');
  });
});

describe('buildAiPayload · TTS typeConfig', () => {
  it('仅含 TTS 行时写 ai.typeConfig 白名单', () => {
    const values = baseValues({
      modelType: 'tts',
      baseUrl: '',
      models: [],
      tts: {
        provider: 'volcengine-v3',
        defaultVoice: ' zh_female_xiaohe_uranus_bigtts ',
        format: 'ogg_opus',
        sampleRate: '24000',
        authMode: 'legacy',
        resourceId: 'seed-tts-2.0',
        protocol: 'http-chunked',
        cluster: 'should-not-send',
        apiVersion: 'should-not-send',
      },
    });
    const ai = buildUpdatePayload(values).ai as Record<string, unknown>;
    expect(ai.baseUrl).toBe('');
    expect(ai.typeConfig).toEqual({
      provider: 'volcengine-v3',
      defaultVoice: 'zh_female_xiaohe_uranus_bigtts',
      format: 'ogg_opus',
      sampleRate: 24000,
      authMode: 'legacy',
      resourceId: 'seed-tts-2.0',
      protocol: 'http-chunked',
    });
  });
});

describe('buildAiPayload · TTS 清理与非 TTS', () => {
  it('不发送不适用/废弃字段；非 TTS 不写 typeConfig', () => {
    const minimax = buildUpdatePayload(
      baseValues({
        modelType: 'tts',
        baseUrl: '',
        models: [],
        tts: {
          provider: 'minimax',
          format: 'wav',
          sampleRate: '16000',
          defaultVoice: '',
          authMode: 'legacy',
          cluster: 'legacy-cluster',
        },
      }),
    ).ai as Record<string, unknown>;
    expect(minimax.typeConfig).toEqual({ provider: 'minimax', format: 'wav', sampleRate: 16000 });
    const rowTts = buildUpdatePayload(
      baseValues({
        tts: { provider: 'openai', format: 'opus' },
        models: [formRow({ type: 'tts', model: 'tts-up', mappings: ['tts-alias'] })],
      }),
    ).ai as Record<string, unknown>;
    expect(rowTts.typeConfig).toEqual({ provider: 'openai', format: 'opus' });
    const nonTts = buildUpdatePayload(baseValues({ tts: { provider: 'openai', format: 'opus' } }))
      .ai as Record<string, unknown>;
    expect(nonTts).not.toHaveProperty('typeConfig');
  });
});

describe('buildAiPayload · 行结构', () => {
  it('模型行只含 model/mappings/enabled/type/endpoints，pricing 仅 configured||stored', () => {
    const payload = buildAiPayload(
      baseValues({
        models: [
          formRow({ model: ' up-a ', mappings: [' alias-a ', 'alias-a', 'alias-b'] }),
          formRow({
            model: 'up-b',
            mappings: ['alias-b2'],
            type: 'embedding',
            endpoints: [{ name: 'E', type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
            pricing: {
              ...emptyRowPricing('embedding'),
              configured: true,
              mode: 'per_request',
              request: '0.01',
            },
          }),
          formRow({
            model: 'up-c',
            mappings: ['alias-c'],
            pricing: { ...emptyRowPricing('chat'), stored: true, input: '1' },
          }),
        ],
      }),
    );
    const models = payload.models as Record<string, unknown>[];
    expect(models[0]).toEqual({
      model: 'up-a',
      mappings: ['alias-a', 'alias-b'],
      enabled: true,
      type: '',
      endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    });
    expect(models[1]).toHaveProperty('pricing');
    expect((models[1].pricing as Record<string, unknown>).configured).toBe(true);
    expect(models[2]).toHaveProperty('pricing');
    expect(models[0]).not.toHaveProperty('upstream');
    expect(models[0]).not.toHaveProperty('capabilities');
    expect(models[0]).not.toHaveProperty('typeConfig');
  });
});

describe('buildAiPayload · 镜像与密钥', () => {
  it('兼容镜像 ai.model：首启用行首个映射；全停用取首行', () => {
    expect(
      buildAiPayload(
        baseValues({
          models: [
            formRow({ mappings: ['a1'], enabled: false }),
            formRow({ model: 'b', mappings: ['b1', 'b2'], enabled: true }),
          ],
        }),
      ).model,
    ).toBe('b1');
    expect(
      buildAiPayload(baseValues({ models: [formRow({ mappings: ['only'], enabled: false })] }))
        .model,
    ).toBe('only');
  });

  it('不写资源级预算/key 策略/密钥字段（密钥走独立接口）', () => {
    const ai = buildAiPayload(baseValues()) as Record<string, unknown>;
    expect(ai).not.toHaveProperty('budget');
    expect(ai).not.toHaveProperty('keyStrategy');
    expect(ai).not.toHaveProperty('apiKey');
    expect(ai).not.toHaveProperty('clearKey');
  });
});

describe('buildTestPayload', () => {
  it('按选中行发送上游 model/有效类型/端点；不发 mappings/价格/预算/能力/typeConfig', () => {
    const payload = buildTestPayload(
      multiFixture(),
      baseValues({
        baseUrl: 'https://api.example.com',
        models: [
          formRow({ model: 'glm-up', mappings: ['alias-glm'] }),
          formRow({
            model: 'embed-up',
            mappings: ['alias-embed'],
            type: 'embedding',
            endpoints: [{ name: 'E', type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
            pricing: { ...emptyRowPricing('embedding'), configured: true, unitPrice: '1' },
          }),
        ],
      }),
      1,
    );
    const ai = payload.ai as Record<string, unknown>;
    expect(ai.model).toBe('embed-up');
    expect(ai.modelType).toBe('embedding');
    expect(ai.endpoints).toEqual([
      { name: 'E', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
    ]);
    expect(ai.protocol).toBe('openai');
    expect(ai).not.toHaveProperty('mappings');
    expect(ai).not.toHaveProperty('pricing');
    expect(ai).not.toHaveProperty('budget');
    expect(ai).not.toHaveProperty('capabilities');
    expect(ai).not.toHaveProperty('typeConfig');
    expect(ai).not.toHaveProperty('thinkingPolicy');
    expect(ai).not.toHaveProperty('models');
  });

  it('行 type 为空时用资源级类型，测试按上游名；越界索引回退 0', () => {
    const ai = buildTestPayload(
      legacyFixture(),
      baseValues({ modelType: 'chat', models: [formRow({ model: 'up-x' })] }),
      9,
    ).ai as Record<string, unknown>;
    expect(ai.model).toBe('up-x');
    expect(ai.modelType).toBe('chat');
    expect(ai.protocol).toBe('anthropic');
  });
});

describe('buildTestPayload · TTS', () => {
  it('TTS 资源测试连接不发送 typeConfig', () => {
    const fixture = legacyFixture();
    fixture.ai = { ...fixture.ai!, modelType: 'tts' };
    const ai = buildTestPayload(
      fixture,
      baseValues({
        modelType: 'tts',
        baseUrl: '',
        tts: { provider: 'openai', format: 'mp3', defaultVoice: 'alloy' },
        models: [
          formRow({
            model: 'tts-1',
            mappings: ['tts-1'],
            type: 'tts',
            endpoints: [
              { name: 'Speech', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
            ],
          }),
        ],
      }),
      0,
    ).ai as Record<string, unknown>;
    expect(ai.modelType).toBe('tts');
    expect(ai).not.toHaveProperty('typeConfig');
    expect(ai).not.toHaveProperty('models');
  });
});

describe('预算与数值工具', () => {
  it('budgetFromAi/emptyBudgetForm/zero transitions', () => {
    const budget = budgetFromAi(legacyFixture().ai);
    expect(budget).toMatchObject({ enabled: true, dailyTokens: '100', dailyCost: '1.5' });
    expect(emptyBudgetForm().softPercent).toBe('80');
    const baseline = budgetFromAi(legacyFixture().ai);
    expect(budgetZeroTransitions({ ...baseline, dailyTokens: '0' }, baseline)).toEqual([
      '每日 Token',
    ]);
    expect(budgetZeroTransitions({ ...baseline, dailyTokens: '' }, baseline)).toEqual([]);
  });

  it('normalizeBaseUrlValue/parse helpers', () => {
    expect(normalizeBaseUrlValue('api.example.com/v1/')).toBe('https://api.example.com/v1');
    expect(parseOptionalNumber('', 7)).toBe(7);
    expect(parseOptionalInteger('1.5', 7)).toBe(7);
  });
});
