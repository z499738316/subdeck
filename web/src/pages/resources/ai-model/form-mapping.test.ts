import { describe, expect, it } from 'vitest';
import type { ResourceAi, ResourceDetail } from '@/lib/api-types';
import {
  applyModelTypeChange,
  budgetFromAi,
  budgetZeroTransitions,
  buildTestPayload,
  buildUpdatePayload,
  computeLocalCost,
  emptyBudgetForm,
  formulaText,
  normalizeBaseUrlValue,
  parseOptionalInteger,
  pricingZeroTransitions,
  resourceToForm,
  sampleUsage,
} from './form-mapping';
import { normalizeUpstreamKeysResponse } from './upstream-keys-normalize';

function fixture(): ResourceDetail {
  return {
    id: 7,
    revision: 3,
    name: ' Demo ',
    description: '说明',
    enabled: true,
    publicPath: '/ai/demo',
    ai: {
      protocol: 'anthropic',
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      baseUrl: 'https://api.example.com',
      model: 'claude-sonnet',
      modelType: 'chat',
      capabilities: ['text', 'vision'],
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
      keyStrategy: 'first',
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
  } as unknown as ResourceDetail;
}

describe('resourceToForm 与 payload', () => {
  it('把资源映射成表单，已存 Key 不回填', () => {
    const values = resourceToForm(fixture());
    expect(values.name).toBe(' Demo ');
    expect(values.apiKey).toBe('');
    expect(values.clearKey).toBe(false);
    expect(values.endpoints).toEqual([{ type: 'anthropic', path: '/v1/messages', method: 'POST' }]);
    expect(values.capabilities).toEqual(['text', 'vision']);
    expect(values.pricingInput).toBe('2');
    expect(values.pricingUnit).toBe('tokens');
    expect(values.pricingUnitSize).toBe('1000000');
    expect(values.typeConfigText).toContain('"foo": "bar"');
  });

  it('chat 的 per_unit 计费回落为 usage，未知单位回落默认值', () => {
    const resource = fixture();
    const pricing = {
      ...resource.ai!.pricing,
      mode: 'per_unit',
      unit: 'images',
    } as unknown as ResourceAi['pricing'];
    resource.ai = { ...resource.ai!, pricing };
    const values = resourceToForm(resource);
    expect(values.pricingMode).toBe('usage');
    expect(values.pricingUnit).toBe('tokens');
  });

  it('更新 payload 带 revision、规整名称与 baseUrl，并附带 keyStrategy', () => {
    const resource = fixture();
    const values = {
      ...resourceToForm(resource),
      name: '  新名称  ',
      baseUrl: 'api.example.com/v1/',
      apiKey: ' sk-test-key ',
    };
    const payload = buildUpdatePayload(resource, values, budgetFromAi(resource.ai), 'first');
    expect(payload.name).toBe('新名称');
    expect(payload.revision).toBe(3);
    const ai = payload.ai as Record<string, unknown>;
    expect(ai.baseUrl).toBe('https://api.example.com/v1');
    expect(ai.apiKey).toBe('sk-test-key');
    expect(ai.keyStrategy).toBe('first');
    expect(ai.pricing).toMatchObject({ mode: 'usage', input: 2, output: 8 });
  });
});

describe('resourceToForm 与 payload · 鉴权与试连', () => {
  it('鉴权 none + clearKey 时只提交 clearKey，不提交 apiKey', () => {
    const resource = fixture();
    const values = {
      ...resourceToForm(resource),
      auth: 'none' as const,
      clearKey: true,
      apiKey: 'should-not-send',
    };
    const ai = buildUpdatePayload(resource, values, budgetFromAi(resource.ai), 'rotate')
      .ai as Record<string, unknown>;
    expect(ai.clearKey).toBe(true);
    expect(ai.apiKey).toBeUndefined();
  });

  it('测试 payload 不包含计费与预算', () => {
    const resource = fixture();
    const payload = buildTestPayload(resource, resourceToForm(resource));
    expect(payload.resourceId).toBe(7);
    const ai = payload.ai as Record<string, unknown>;
    expect(ai.pricing).toBeUndefined();
    expect(ai.budget).toBeUndefined();
    expect(ai.model).toBe('claude-sonnet');
  });

  it('规整 baseUrl：补协议、去末尾斜杠与锚点', () => {
    expect(normalizeBaseUrlValue('')).toBe('');
    expect(normalizeBaseUrlValue('api.example.com/v1/')).toBe('https://api.example.com/v1');
    expect(normalizeBaseUrlValue('http://host:8080/base/#x')).toBe('http://host:8080/base');
  });
});

describe('计费与预算转换', () => {
  it('非 0 价格变为 0 时列出字段', () => {
    const resource = fixture();
    const values = { ...resourceToForm(resource), pricingInput: '0' };
    expect(pricingZeroTransitions(values, resource.ai)).toEqual(['输入价格']);
  });

  it('预算额度变为 0 时列出字段，清空不触发', () => {
    const baseline = budgetFromAi(fixture().ai);
    expect(budgetZeroTransitions({ ...baseline, dailyTokens: '0' }, baseline)).toEqual([
      '每日 Token',
    ]);
    expect(budgetZeroTransitions({ ...baseline, dailyTokens: '' }, baseline)).toEqual([]);
  });

  it('本地试算按量/按次/按单位', () => {
    const resource = fixture();
    const values = resourceToForm(resource);
    const sample = sampleUsage('tokens', 1_000_000);
    expect(computeLocalCost(values, sample)).toBeCloseTo(1.02, 10);
    expect(computeLocalCost({ ...values, pricingMode: 'per_request' }, sample)).toBeCloseTo(
      0.5,
      10,
    );
    const perUnit = {
      ...values,
      pricingMode: 'per_unit' as const,
      pricingUnit: 'characters' as const,
      pricingUnitSize: '1000',
      pricingUnitPrice: '3',
      pricingMultiplier: '1',
    };
    expect(computeLocalCost(perUnit, { ...sample, units: 500 })).toBeCloseTo(1.5, 10);
    expect(formulaText(values)).toContain('1,000,000');
  });

  it('解析整数失败时使用兜底值', () => {
    expect(parseOptionalInteger('12', 0)).toBe(12);
    expect(parseOptionalInteger('1.5', 7)).toBe(7);
    expect(emptyBudgetForm().softPercent).toBe('80');
  });
});

describe('切换模型类型', () => {
  it('切到 TTS 时初始化供应商配置、能力与计费单位', () => {
    const values = resourceToForm(fixture());
    const patch = applyModelTypeChange(values, 'tts');
    expect(patch.endpoints).toEqual([
      { type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
    ]);
    expect(patch.capabilities).toEqual(['text']);
    expect(patch.pricingUnit).toBe('characters');
    expect(patch.pricingUnitSize).toBe('10000');
    expect(JSON.parse(patch.typeConfigText ?? '{}')).toMatchObject({ provider: 'openai' });
  });

  it('切离 TTS 时移除供应商专属字段', () => {
    const values = {
      ...resourceToForm(fixture()),
      modelType: 'tts' as const,
      typeConfigText: JSON.stringify({
        provider: 'volcengine-v3',
        format: 'mp3',
        sampleRate: 24000,
        keep: true,
      }),
    };
    const patch = applyModelTypeChange(values, 'embedding');
    const config = JSON.parse(patch.typeConfigText ?? '{}') as Record<string, unknown>;
    expect(config).toEqual({ keep: true });
    expect(patch.pricingUnit).toBe('tokens');
    expect(patch.baseUrl).toBe('https://api.example.com');
  });
});

describe('上游密钥响应归一化', () => {
  it('过滤无效项、生成默认密钥并计算上限', () => {
    const data = normalizeUpstreamKeysResponse(
      {
        strategy: 'first',
        max: 5,
        count: 2,
        items: [{ id: 1, name: 'A', mask: '****', enabled: false, weight: 20 }, { name: '无 id' }],
      },
      true,
    );
    expect(data.items).toHaveLength(1);
    expect(data.items[0]).toMatchObject({ id: 1, name: 'A', enabled: false, weight: 20 });
    expect(data.max).toBe(5);
    expect(data.strategy).toBe('first');
    expect(data.defaultKey).toMatchObject({ isDefault: true, set: true });
  });

  it('空响应回落 10 个上限并标记未设置 Key', () => {
    const data = normalizeUpstreamKeysResponse({}, false);
    expect(data.max).toBe(10);
    expect(data.count).toBe(0);
    expect(data.defaultKey.set).toBe(false);
    expect(data.defaultKey.mask).toBe('');
  });
});
