import type { FieldErrors } from 'react-hook-form';
import { describe, expect, it } from 'vitest';
import type { AiModelFormValues, AiModelRowValues } from '../ai-model/schema';
import {
  clusterRowErrorTexts,
  clusterRowView,
  clusterRowViews,
  filterRowIndexes,
  modelFilterEnabledMatches,
  withRowErrors,
} from './row-view';

function endpoint(
  name: string,
  type: string,
  path: string,
  method: 'POST' | 'GET' = 'POST',
): AiModelRowValues['endpoints'][number] {
  return { name, type, path, method };
}

function row(partial: Partial<AiModelRowValues> = {}): AiModelRowValues {
  return {
    model: '',
    mappings: [],
    enabled: true,
    type: '',
    endpoints: [endpoint('Anthropic', 'anthropic', '/v1/messages')],
    ...partial,
  } as AiModelRowValues;
}

function formValues(overrides: Partial<AiModelFormValues> = {}): AiModelFormValues {
  return {
    name: '演示集群',
    description: '',
    enabled: true,
    modelType: 'chat',
    baseUrl: 'https://api.example.com/v1',
    models: [row()],
    auth: 'auto',
    apiKey: '',
    clearKey: false,
    ...overrides,
  } as AiModelFormValues;
}

describe('clusterRowView · 上游名/对外名/价格', () => {
  it('默认类型回退 + 多个对外名摘要 + 未计费', () => {
    const values = formValues({
      modelType: 'chat',
      models: [
        row({
          model: 'gpt-4o',
          mappings: ['alias-a', 'alias-b', 'alias-c'],
          type: '',
        }),
      ],
    });
    const view = clusterRowView(values, 0)!;
    expect(view.model).toBe('gpt-4o');
    expect(view.modelLabel).toBe('gpt-4o');
    expect(view.typeInherited).toBe(true);
    expect(view.typeShort).toBe('对话');
    expect(view.mappingCount).toBe(3);
    expect(view.mappingPreview).toBe('alias-a、alias-b +1');
    expect(view.mappingTitle).toBe('alias-a、alias-b、alias-c');
    expect(view.pricingSource).toBe('none');
    expect(view.pricingLabel).toBe('未计费');
    expect(view.pricingAllZero).toBe(false);
    expect(view.endpoints.count).toBe(1);
    expect(view.endpoints.text).toContain('Anthropic · /v1/messages');
  });

  it('行价启用计费时显示本行与摘要；全 0 标记', () => {
    const values = formValues({
      models: [
        row({
          model: 'gpt-4o',
          mappings: ['gpt-4o'],
          type: 'chat',
          pricing: {
            configured: true,
            stored: true,
            mode: 'usage',
            expression: '',
            input: '0',
            output: '0',
            cacheWrite: '0',
            cacheRead: '0',
            request: '0',
            multiplier: '1',
            unit: 'tokens',
            unitSize: '1000000',
            unitPrice: '0',
          },
        }),
      ],
    });
    const view = clusterRowView(values, 0)!;
    expect(view.pricingSource).toBe('row');
    expect(view.pricingLabel).toBe('本行');
    expect(view.pricingSummary).toContain('按量');
    expect(view.pricingAllZero).toBe(true);
  });
});

describe('clusterRowView · 行边界', () => {
  it('行不存在时返回 null，clusterRowViews 只返回实际行', () => {
    const values = formValues();
    expect(clusterRowView(values, 1)).toBeNull();
    expect(clusterRowViews(values)).toHaveLength(1);
  });
});

describe('clusterRowErrorTexts · 行错误', () => {
  it('保留模型/端点/价格错误，对外名错误留给映射 Tab', () => {
    const values = formValues({
      models: [row({ model: 'gpt-4o', mappings: ['gpt-4o'] })],
    });
    const errors = {
      models: [
        {
          model: { type: 'manual', message: '上游模型名不能为空' },
          mappings: [{ type: 'manual', message: '对外名不能为空' }],
          endpoints: [{ path: { type: 'manual', message: '路径需以 / 开头' } }],
          pricing: { input: { type: 'manual', message: '输入价格必须是数字' } },
        },
      ],
    } as unknown as FieldErrors<AiModelFormValues>;
    const texts = clusterRowErrorTexts(errors, values, 0);
    expect(texts).toHaveLength(3);
    expect(texts.join('\n')).not.toContain('对外名');
    expect(texts.join('\n')).toContain('端点 1 · JSON');
    expect(texts.join('\n')).toContain('价格 · 输入价格');
  });

  it('withRowErrors 写入错误数量', () => {
    const values = formValues({ models: [row({ model: 'gpt-4o', mappings: ['gpt-4o'] })] });
    const errors = {
      models: [{ model: { type: 'manual', message: '必填' } }],
    } as unknown as FieldErrors<AiModelFormValues>;
    const view = withRowErrors(clusterRowView(values, 0)!, errors, values);
    expect(view.errorCount).toBe(1);
  });
});

describe('filterRowIndexes · 搜索上游名与对外名', () => {
  const values = formValues({
    models: [
      row({ model: 'gpt-4o', mappings: ['alias-chat'] }),
      row({ model: 'embed-up', mappings: ['alias-embed'], type: 'embedding', enabled: false }),
    ],
  });

  it('按上游名搜索', () => {
    expect(filterRowIndexes(values, { query: 'gpt', type: 'all', enabled: 'all' })).toEqual([0]);
  });

  it('按对外名搜索（大写不敏感）', () => {
    expect(filterRowIndexes(values, { query: 'ALIAS-EMBED', type: 'all', enabled: 'all' })).toEqual(
      [1],
    );
  });

  it('类型与启用状态筛选', () => {
    expect(filterRowIndexes(values, { query: '', type: 'embedding', enabled: 'all' })).toEqual([1]);
    expect(filterRowIndexes(values, { query: '', type: 'all', enabled: 'on' })).toEqual([0]);
    expect(modelFilterEnabledMatches('off', false)).toBe(true);
    expect(modelFilterEnabledMatches('on', false)).toBe(false);
  });
});
