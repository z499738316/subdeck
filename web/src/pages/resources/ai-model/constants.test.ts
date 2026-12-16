import { describe, expect, it } from 'vitest';
import {
  SECTION_KEYS,
  buildTimePresets,
  deriveProtocol,
  endpointSemantic,
  formatPrice,
} from './constants';
import {
  formChatProtocol,
  formEffectiveTypes,
  formEnabledModelCount,
  formEndpointCount,
  formFirstEnabledModelIndex,
  formInheritedEndpointRows,
  formModelRows,
  formRowEndpoints,
  formTypeSummary,
} from './form-models';
import { emptyRowPricing } from './schema';
import { emptyRowBudget } from '@/lib/ai-model-budget';
import type { AiModelFormValues, AiModelRowValues } from './schema';

function row(overrides: Partial<AiModelRowValues> = {}): AiModelRowValues {
  return {
    model: 'up',
    mappings: ['alias'],
    enabled: true,
    type: '',
    pricing: emptyRowPricing(),
    budget: emptyRowBudget(),
    endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    ...overrides,
  };
}

function formValues(overrides: Partial<AiModelFormValues> = {}): AiModelFormValues {
  return {
    name: 'x',
    description: '',
    enabled: true,
    modelType: 'chat',
    baseUrl: 'https://api.example.com',
    models: [row()],
    auth: 'auto',
    thinkingPolicy: 'auto',
    ...overrides,
  };
}

describe('常量与工具', () => {
  it('三 Tab 的 SectionKey 与 label', () => {
    expect(SECTION_KEYS).toEqual(['basic', 'models', 'mappings']);
  });

  it('deriveProtocol 按端点类型/路径判断', () => {
    expect(
      deriveProtocol([{ name: 'A', type: 'anthropic', path: '/v1/messages', method: 'POST' }]),
    ).toBe('anthropic');
    expect(
      deriveProtocol([{ name: 'C', type: 'openai', path: '/v1/chat/completions', method: 'POST' }]),
    ).toBe('openai');
  });

  it('endpointSemantic 复用 lib 实现', () => {
    expect(endpointSemantic({ name: 'x', type: 'anthropic', path: '', method: 'POST' })).toBe(
      'anthropic',
    );
    expect(
      endpointSemantic({ name: 'x', type: 'volc-tts', path: '/v1/audio/speech', method: 'POST' }),
    ).toBeNull();
  });

  it('buildTimePresets/formatPrice', () => {
    const presets = buildTimePresets(new Date('2026-01-01T00:00:00Z'));
    expect(presets[0].label).toBe('现在');
    expect(presets[0].value).toBe('2026-01-01T08:00');
    expect(formatPrice(0)).toBe('¥0');
    expect(formatPrice(1.234)).toBe('¥1.23');
  });
});

describe('form-models 派生', () => {
  it('formModelRows 使用新行结构（上游名/映射/有效类型/端点）', () => {
    const rows = formModelRows(
      formValues({
        models: [
          row({ model: 'up-a', mappings: ['a1', 'a2'] }),
          row({
            model: 'up-b',
            mappings: ['b1'],
            type: 'embedding',
            endpoints: [{ name: 'E', type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
          }),
        ],
      }),
    );
    expect(rows.map((item) => [item.model, item.mappings, item.effectiveType])).toEqual([
      ['up-a', ['a1', 'a2'], 'chat'],
      ['up-b', ['b1'], 'embedding'],
    ]);
    expect(rows[0].effectiveEndpoints[0].name).toBe('Anthropic');
  });
});

describe('form-models 类型与端点', () => {
  it('类型摘要/启用数/首启用行', () => {
    const values = formValues({
      models: [
        row({ model: 'a', mappings: ['a1'], enabled: false }),
        row({ model: 'b', mappings: ['b1'], type: 'embedding' }),
      ],
    });
    expect(formEffectiveTypes(values)).toEqual(['chat', 'embedding']);
    expect(formTypeSummary(values)).toBe('对话 / 向量');
    expect(formEnabledModelCount(values)).toBe(1);
    expect(formFirstEnabledModelIndex(values)).toBe(1);
  });

  it('formChatProtocol 取首个对话协议 → fallback', () => {
    expect(
      formChatProtocol(
        formValues({
          models: [
            row({
              endpoints: [
                { name: 'C', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
              ],
            }),
          ],
        }),
      ),
    ).toBe('openai');
    expect(formChatProtocol(formValues({ models: [] }), 'anthropic')).toBe('anthropic');
  });

  it('formRowEndpoints 返回原始端点；显式空端点（FetchModels 新增行）保持为空', () => {
    const values = formValues({
      models: [row({ model: 'e', mappings: ['e1'], type: 'embedding', endpoints: [] })],
    });
    expect(formRowEndpoints(values, 0)).toEqual([]);
  });

  it('formEndpointCount 统计所有行；formInheritedEndpointRows 只列空行', () => {
    const values = formValues({
      models: [row(), row({ model: 'b', mappings: ['b1'], endpoints: [] })],
    });
    expect(formEndpointCount(values)).toBe(1);
    expect(formInheritedEndpointRows(values)).toEqual([1]);
  });
});
