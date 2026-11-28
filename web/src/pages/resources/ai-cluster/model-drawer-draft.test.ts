import { describe, expect, it } from 'vitest';
import type { AiModelRowValues } from '../ai-model/schema';
import {
  draftPayload,
  effectiveTypeOf,
  materializeMappings,
  typeChangeMessage,
  validateDraft,
} from './model-drawer-draft';

function endpoint(
  name: string,
  type: string,
  path: string,
  method: 'POST' | 'GET' = 'POST',
): AiModelRowValues['endpoints'][number] {
  return { name, type, path, method };
}

function draft(partial: Partial<AiModelRowValues> = {}): AiModelRowValues {
  return {
    model: 'up-a',
    mappings: ['alias-a'],
    enabled: true,
    type: 'chat',
    endpoints: [endpoint('Anthropic', 'anthropic', '/v1/messages')],
    pricing: {
      configured: false,
      stored: false,
      mode: 'usage',
      expression: '',
      input: '',
      output: '',
      cacheWrite: '',
      cacheRead: '',
      request: '',
      multiplier: '1',
      unit: 'tokens',
      unitSize: '1000000',
      unitPrice: '',
    },
    budget: {
      enabled: false,
      dailyTokens: '',
      monthlyTokens: '',
      dailyCost: '',
      monthlyCost: '',
      softPercent: '80',
      hardAction: 'reject',
    },
    ...partial,
  };
}

describe('validateDraft · 基础与端点', () => {
  it('合法的对话模型无错误', () => {
    const errors = validateDraft(draft(), 'chat');
    expect(errors.count).toBe(0);
    expect(errors.first).toBeUndefined();
  });

  it('端点 JSON 解析错误定位到该行 JSON', () => {
    const errors = validateDraft(draft(), 'chat', { 0: 'JSON 格式错误。' });
    expect(errors.endpointFields[0]).toEqual({ json: 'JSON 格式错误。' });
    expect(errors.first).toEqual({
      section: 'endpoints',
      endpointIndex: 0,
      endpointField: 'json',
    });
    expect(errors.count).toBe(1);
  });

  it('名称重复定位到名称输入', () => {
    const errors = validateDraft(
      draft({
        endpoints: [
          endpoint('A', 'anthropic', '/v1/messages'),
          endpoint('A', 'openai', '/v1/chat/completions'),
        ],
      }),
      'chat',
    );
    expect(errors.endpointFields[1]).toEqual({ name: '端点名称重复：A。' });
    expect(errors.first).toEqual({
      section: 'endpoints',
      endpointIndex: 1,
      endpointField: 'name',
    });
  });

  it('端点类型与模型类型不兼容定位到 JSON', () => {
    const errors = validateDraft(
      draft({ endpoints: [endpoint('Embeddings', 'embeddings', '/v1/embeddings')] }),
      'chat',
    );
    expect(errors.endpointFields[0]?.json).toBe('端点类型与模型类型不兼容。');
    expect(errors.first).toEqual({
      section: 'endpoints',
      endpointIndex: 0,
      endpointField: 'json',
    });
  });
});

describe('validateDraft · 端点规则', () => {
  it('模型内有效端点类型重复（不区分大小写）', () => {
    const errors = validateDraft(
      draft({
        endpoints: [
          endpoint('A', 'anthropic', '/v1/messages'),
          endpoint('B', 'Anthropic', '/v1/messages'),
        ],
      }),
      'chat',
    );
    expect(errors.endpointFields[1]?.json).toBe('端点类型重复：Anthropic。');
  });

  it('非对话恰好 1 条；chat ≤16', () => {
    const nonChat = validateDraft(
      draft({
        type: 'embedding',
        endpoints: [
          endpoint('Embeddings', 'embeddings', '/v1/embeddings'),
          endpoint('Embeddings 2', 'embeddings', '/v1/embeddings/2'),
        ],
      }),
      'chat',
    );
    expect(nonChat.endpoints).toContain('非对话模型只能有 1 条端点。');
    expect(nonChat.first).toEqual({ section: 'endpoints' });

    const many = Array.from({ length: 17 }, (_, index) =>
      endpoint(`E${index}`, 'anthropic', `/v1/messages/${index}`),
    );
    const chat = validateDraft(draft({ endpoints: many }), 'chat');
    expect(chat.endpoints).toContain('对话模型最多 16 条端点。');
  });

  it('空端点合法（自动默认），不阻断完成', () => {
    const errors = validateDraft(draft({ endpoints: [] }), 'chat');
    expect(errors.count).toBe(0);
    expect(errors.endpoints).toEqual([]);
    expect(errors.first).toBeUndefined();
    const embedding = validateDraft(draft({ type: 'embedding', endpoints: [] }), 'chat');
    expect(embedding.count).toBe(0);
  });
});

describe('validateDraft · 价格与预算', () => {
  it('chat 拒绝 per_unit', () => {
    const errors = validateDraft(
      draft({
        pricing: { ...draft().pricing, configured: true, mode: 'per_unit', unit: 'tokens' },
      }),
      'chat',
    );
    expect(errors.pricingFields.mode).toBe('对话模型不支持按单位计费');
    expect(errors.first).toEqual({ section: 'pricing', pricingField: 'mode' });
  });

  it('非对话单位不兼容给出错误；configured=false 不校验', () => {
    const embeddingDraft = draft({
      type: 'embedding',
      endpoints: [endpoint('Embeddings', 'embeddings', '/v1/embeddings')],
      pricing: {
        ...draft().pricing,
        configured: true,
        mode: 'per_unit',
        unit: 'images',
        unitSize: '1000',
        unitPrice: '1',
      },
    });
    const errors = validateDraft(embeddingDraft, 'chat');
    expect(errors.pricingFields.unit).toBe('计费单位与模型类型不兼容');

    const disabled = draft({
      pricing: { ...draft().pricing, configured: false, mode: 'per_unit', unit: 'tokens' },
    });
    expect(validateDraft(disabled, 'chat').count).toBe(0);
  });

  it('预算错误汇总到 budget/budgetFields 并定位字段', () => {
    const errors = validateDraft(
      draft({ budget: { ...draft().budget, dailyTokens: 'abc' } }),
      'chat',
    );
    expect(errors.budgetFields.dailyTokens).toBe('Token 限额必须是 0–1000000000000 的整数');
    expect(errors.budget).toContain('Token 限额必须是 0–1000000000000 的整数');
    expect(errors.first).toEqual({ section: 'budget', budgetField: 'dailyTokens' });
  });

  it('预算关闭但保留值时不产生错误', () => {
    const errors = validateDraft(
      draft({ budget: { ...draft().budget, enabled: false, dailyTokens: '500' } }),
      'chat',
    );
    expect(errors.count).toBe(0);
  });
});

describe('draftPayload / materializeMappings', () => {
  it('空对外名在上游名存在时默认同名；trim 与去重', () => {
    expect(materializeMappings(draft({ model: ' up ', mappings: [] }))).toEqual(['up']);
    expect(materializeMappings(draft({ mappings: [' a ', 'a', 'b'] }))).toEqual(['a', 'b']);
  });

  it('payload 保留对外名/类型/启用/价格/预算并补齐端点名称', () => {
    const payload = draftPayload(
      draft({
        endpoints: [endpoint('', 'anthropic', '/v1/messages')],
        pricing: { ...draft().pricing, configured: true, stored: true },
        budget: { ...draft().budget, enabled: true, monthlyTokens: '1000' },
      }),
    );
    expect(payload.model).toBe('up-a');
    expect(payload.mappings).toEqual(['alias-a']);
    expect(payload.endpoints[0].name).toBe('Anthropic');
    expect(payload.pricing.configured).toBe(true);
    expect(payload.budget).toEqual({
      enabled: true,
      dailyTokens: '',
      monthlyTokens: '1000',
      dailyCost: '',
      monthlyCost: '',
      softPercent: '80',
      hardAction: 'reject',
    });
  });

  it('旧行 type 为空时仍按资源类型计算有效类型', () => {
    expect(effectiveTypeOf(draft({ type: '' }), 'embedding')).toBe('embedding');
    expect(draftPayload(draft({ type: '' })).type).toBe('');
  });

  it('类型切换文案', () => {
    expect(typeChangeMessage()).toBe('端点类型与计费单位可能需要修正。');
  });
});
