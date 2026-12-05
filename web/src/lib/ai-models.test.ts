import { describe, expect, it } from 'vitest';
import type { AiModelEntry } from './ai-models';
import type { ResourceAi, ResourceSummary } from './contracts/generated';
import {
  aiEffectivePricingForModel,
  aiEffectivePricingForRow,
  aiModelRows,
  endpointCountOf,
  endpointTypeUnionOf,
  endpointUnionOf,
  firstDisplayEndpointPath,
  firstRowEndpoints,
  modelCountOf,
  normalizeAiModelEntry,
  primaryMappingOfRows,
  rowEndpointsInherited,
} from './ai-models';

function ai(partial: Partial<ResourceAi>): ResourceAi {
  return {
    protocol: 'anthropic',
    endpoints: [],
    baseUrl: 'https://api.example.com',
    model: 'demo',
    modelType: 'chat',
    capabilities: [],
    typeConfig: {},
    limits: {},
    auth: 'auto',
    allowPrivate: true,
    thinkingPolicy: 'auto',
    hasKey: true,
    budget: {} as ResourceAi['budget'],
    keyStrategy: '',
    pricing: {} as ResourceAi['pricing'],
    ...partial,
  } as ResourceAi;
}

function entry(partial: Partial<AiModelEntry>): AiModelEntry {
  return {
    model: 'm',
    mappings: ['m'],
    enabled: true,
    type: '',
    ...partial,
  };
}

function resource(partial: Partial<ResourceAi>): ResourceSummary {
  return { id: 1, ai: ai(partial) } as ResourceSummary;
}

const rowPricing = {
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
};

describe('normalizeAiModelEntry', () => {
  it('trim/去重 mappings；缺失时默认 [model]；端点补齐 name', () => {
    expect(
      normalizeAiModelEntry({
        model: ' up-a ',
        mappings: [' a ', 'a', '', 'b'],
        enabled: false,
        type: 'chat',
        endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'post' }],
        pricing: rowPricing,
      }),
    ).toEqual({
      model: 'up-a',
      mappings: ['a', 'b'],
      enabled: false,
      type: 'chat',
      endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
      pricing: rowPricing,
    });
    expect(normalizeAiModelEntry({ model: 'up-b' }).mappings).toEqual(['up-b']);
    expect(normalizeAiModelEntry({ model: '', upstream: 'x', capabilities: ['text'] })).toEqual({
      model: '',
      mappings: [],
      enabled: true,
      type: '',
      endpoints: [],
      pricing: {},
    });
  });

  it('未知类型归为空（读取时回退资源级类型）', () => {
    expect(normalizeAiModelEntry({ model: 'x', type: 'CHAT' }).type).toBe('chat');
    expect(normalizeAiModelEntry({ model: 'x', type: 'unknown' }).type).toBe('');
  });
});

describe('aiModelRows 行视图', () => {
  it('行映射/类型/端点/价格来源按新结构派生', () => {
    const rows = aiModelRows(
      ai({
        modelType: 'chat',
        models: [
          entry({
            model: 'up-a',
            mappings: ['alias-a1', 'alias-a2'],
            pricing: { configured: true, mode: 'per_request', request: 0.01, multiplier: 2 },
          }),
          entry({ model: 'up-b', mappings: ['alias-b'], type: 'embedding' }),
        ],
      }),
    );
    expect(
      rows.map((row) => [row.model, row.mappings, row.mappingCount, row.effectiveType]),
    ).toEqual([
      ['up-a', ['alias-a1', 'alias-a2'], 2, 'chat'],
      ['up-b', ['alias-b'], 1, 'embedding'],
    ]);
    expect(rows[0].pricingSource).toBe('row');
    expect(rows[0].effectivePricing).toMatchObject({
      mode: 'per_request',
      request: 0.01,
      multiplier: 2,
      configured: true,
    });
    expect(rows[1].pricingSource).toBe('none');
    expect(rows[1].effectivePricing).toMatchObject({ mode: 'usage', input: 0, configured: false });
  });

  it('旧单模型 ai.model 回退 1 行 1 映射；空模型无行', () => {
    const legacy = aiModelRows(ai({ model: 'legacy-model', modelType: 'embedding' }));
    expect(legacy).toHaveLength(1);
    expect(legacy[0]).toMatchObject({
      model: 'legacy-model',
      mappings: ['legacy-model'],
      mappingCount: 1,
      effectiveType: 'embedding',
      endpointsInherited: true,
    });
    expect(aiModelRows(ai({ model: '' }))).toEqual([]);
  });
});

describe('aiModelRows 端点回退', () => {
  it('行端点带 name；无端点回退资源级兼容子集/类型默认', () => {
    const rows = aiModelRows(
      ai({
        endpoints: [
          { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
          { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
        ],
        models: [
          entry({ model: 'chat' }),
          entry({
            model: 'embed',
            type: 'embedding',
            endpoints: [{ name: '自建', type: 'embeddings', path: '/custom/embed', method: 'GET' }],
          }),
        ],
      }),
    );
    expect(rows[0].endpointsInherited).toBe(true);
    expect(rows[0].effectiveEndpoints).toEqual([
      { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
    ]);
    expect(rows[1].endpointsInherited).toBe(false);
    expect(rows[1].effectiveEndpoints).toEqual([
      { name: '自建', type: 'embeddings', path: '/custom/embed', method: 'GET' },
    ]);
    const tts = aiModelRows(
      ai({ protocol: 'openai', models: [entry({ model: 'x', type: 'tts' })] }),
    );
    expect(tts[0].effectiveEndpoints).toEqual([
      { name: 'Speech', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
    ]);
  });
});

describe('AI 行端点并集与回退标记', () => {
  it('端点并集按 type 去重保留首次顺序；计数含停用行', () => {
    const value = resource({
      models: [
        entry({
          model: 'a',
          endpoints: [
            { name: 'Chat', type: 'openai', path: '/v1/a', method: 'POST' },
            { name: 'Responses', type: 'openai-response', path: '/v1/responses', method: 'POST' },
          ],
        }),
        entry({
          model: 'b',
          enabled: false,
          endpoints: [
            { name: '重复', type: 'OpenAI', path: '/v1/b', method: 'POST' },
            { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
          ],
        }),
      ],
    });
    expect(endpointUnionOf(value).map((endpoint) => endpoint.type)).toEqual([
      'openai',
      'openai-response',
      'anthropic',
    ]);
    expect(endpointTypeUnionOf(value)).toEqual(['openai', 'openai-response', 'anthropic']);
    expect(endpointCountOf(value)).toBe(4);
    expect(modelCountOf(value)).toBe(2);
    expect(firstRowEndpoints(value.ai)).toHaveLength(2);
    expect(firstDisplayEndpointPath(value.ai)).toBe('/v1/a');
  });

  it('rowEndpointsInherited 只按原始行端点判断', () => {
    const value = resource({
      endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      models: [
        entry({ model: 'a' }),
        entry({
          model: 'b',
          endpoints: [
            { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
          ],
        }),
      ],
    });
    expect(rowEndpointsInherited(value, 0)).toBe(true);
    expect(rowEndpointsInherited(value, 1)).toBe(false);
    expect(rowEndpointsInherited(value, 5)).toBe(false);
    expect(firstDisplayEndpointPath({ ...value.ai, models: undefined } as ResourceAi)).toBe(
      '/v1/messages',
    );
  });
});

describe('行价格视图 · 仅本行/未计费', () => {
  it('行 configured=true 按行计价；否则未计费并使用类型默认单位', () => {
    const rows = aiModelRows(
      ai({
        pricing: rowPricing as never,
        models: [
          entry({
            model: 'a',
            pricing: {
              configured: true,
              mode: 'per_request',
              request: 0.01,
              multiplier: 2,
              unit: 'tokens',
              unitSize: 1,
            },
          }),
          entry({ model: 'b' }),
          entry({ model: 'c', type: 'tts' }),
        ],
      }),
    );
    expect(rows[0].pricingSource).toBe('row');
    expect(rows[1].pricingSource).toBe('none');
    // 集群默认 configured=true 不参与：行未计费就是未计费。
    expect(rows[1].effectivePricing).toMatchObject({ mode: 'usage', input: 0, configured: false });
    expect(rows[2].effectivePricing.unit).toBe('characters');
    expect(rows[2].effectivePricing.unitSize).toBe(10_000);
  });

  it('aiEffectivePricingForRow/Model：按行与按映射命中', () => {
    const value = ai({
      models: [
        entry({
          model: 'up-a',
          mappings: ['alias-a'],
          pricing: { configured: true, mode: 'per_request', request: 0.5 },
        }),
        entry({ model: 'up-b', mappings: ['alias-b'], type: 'tts' }),
      ],
    });
    expect(
      aiEffectivePricingForRow(value, { pricing: { configured: true, request: 0.7 } }),
    ).toMatchObject({
      mode: 'usage',
      request: 0.7,
    });
    expect(aiEffectivePricingForModel(value, 'alias-a').mode).toBe('per_request');
    expect(aiEffectivePricingForModel(value, 'up-b').unit).toBe('characters');
    expect(aiEffectivePricingForModel(value, 'missing').mode).toBe('per_request');
  });
});

describe('primaryMappingOfRows', () => {
  it('首启用行首个映射；无启用行取首行；无行空串', () => {
    expect(
      primaryMappingOfRows([
        { model: 'a', mappings: ['alias-a'], enabled: false },
        { model: 'b', mappings: ['alias-b1', 'alias-b2'], enabled: true },
      ]),
    ).toBe('alias-b1');
    expect(primaryMappingOfRows([{ model: 'a', mappings: ['alias-a'], enabled: false }])).toBe(
      'alias-a',
    );
    expect(primaryMappingOfRows([])).toBe('');
  });
});
