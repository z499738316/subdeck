import type { FieldErrors } from 'react-hook-form';
import { describe, expect, it } from 'vitest';
import type { AiModelFormValues, AiModelRowValues } from '../ai-model/schema';
import { formModelRows } from '../ai-model/form-models';
import {
  clusterErrorItems,
  clusterFieldLabel,
  clusterTargetForPath,
  firstClusterErrorPath,
} from './cluster-errors';

function row(partial: Partial<AiModelRowValues> = {}): AiModelRowValues {
  return {
    model: '',
    mappings: [],
    enabled: true,
    type: '',
    endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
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
    models: [
      row({ model: 'gpt-4o', mappings: ['gpt-4o'] }),
      row({ model: 'embed', mappings: ['embed'], type: 'embedding' }),
    ],
    auth: 'auto',
    thinkingPolicy: 'auto',
    ...overrides,
  } as AiModelFormValues;
}

const rows = formModelRows(formValues());

describe('clusterFieldLabel', () => {
  it('模型 / 对外名 / 端点 / 价格标签与 02 §8.2 文案一致', () => {
    expect(clusterFieldLabel('models.0.mappings', rows)).toBe('模型映射');
    expect(clusterFieldLabel('models.0.mappings.1', rows)).toBe('模型映射 · 第 2 行（模型 1）');
    expect(clusterFieldLabel('models.0.endpoints.1.path', rows)).toBe(
      '模型 1（gpt-4o） · 端点 2 · JSON',
    );
    expect(clusterFieldLabel('models.0.endpoints.1.name', rows)).toBe(
      '模型 1（gpt-4o） · 端点 2 · 名称',
    );
    expect(clusterFieldLabel('models.0.model', rows)).toBe('模型 1（gpt-4o） · 上游模型名');
    expect(clusterFieldLabel('models.0.pricing', rows)).toBe('模型 1（gpt-4o） · 价格');
    expect(clusterFieldLabel('models.0.pricing.input', rows)).toBe(
      '模型 1（gpt-4o） · 价格 · 输入价格',
    );
    expect(clusterFieldLabel('models.0.type', rows)).toBe('模型 1（gpt-4o） · 类型');
    expect(clusterFieldLabel('models.1', rows)).toBe('模型 2（embed）');
  });

  it('顶层与预算字段', () => {
    expect(clusterFieldLabel('models', rows)).toBe('模型列表');
    expect(clusterFieldLabel('models.9.model', rows)).toBe('模型列表');
    expect(clusterFieldLabel('baseUrl', rows)).toBe('接口地址');
    expect(clusterFieldLabel('thinkingPolicy', rows)).toBe('Thinking 策略');
    expect(clusterFieldLabel('budget.dailyTokens', rows)).toBe('资源预算 · 每日 Token 上限');
    expect(clusterFieldLabel('unknown', rows)).toBe('unknown');
  });

  it('TTS 上游配置字段标签', () => {
    expect(clusterFieldLabel('tts.provider', rows)).toBe('TTS 上游配置 · 上游供应商');
    expect(clusterFieldLabel('tts.protocol', rows)).toBe('TTS 上游配置 · 协议');
    expect(clusterFieldLabel('tts.apiVersion', rows)).toBe('TTS 上游配置 · API 版本');
    expect(clusterFieldLabel('tts', rows)).toBe('TTS 上游配置');
  });
});

describe('clusterTargetForPath', () => {
  it('对外名错误定位到映射 Tab 的具体输入', () => {
    expect(clusterTargetForPath('models.0.mappings')).toEqual({
      tab: 'mappings',
      modelIndex: 0,
      mappingIndex: 0,
    });
    expect(clusterTargetForPath('models.0.mappings.2')).toEqual({
      tab: 'mappings',
      modelIndex: 0,
      mappingIndex: 2,
    });
  });

  it('模型基础/端点/价格错误打开抽屉对应区', () => {
    expect(clusterTargetForPath('models.0.model')).toEqual({
      tab: 'models',
      drawer: { index: 0, mode: 'edit', section: 'basic', field: 'model' },
    });
    expect(clusterTargetForPath('models.0.type')).toEqual({
      tab: 'models',
      drawer: { index: 0, mode: 'edit', section: 'basic', field: 'type' },
    });
    expect(clusterTargetForPath('models.0.enabled')).toEqual({
      tab: 'models',
      drawer: { index: 0, mode: 'edit', section: 'basic', field: 'enabled' },
    });
    expect(clusterTargetForPath('models.1.endpoints')).toEqual({
      tab: 'models',
      drawer: {
        index: 1,
        mode: 'edit',
        section: 'endpoints',
        field: undefined,
        endpointIndex: undefined,
        endpointField: undefined,
      },
    });
    expect(clusterTargetForPath('models.1.endpoints.0.name')).toMatchObject({
      tab: 'models',
      drawer: { index: 1, section: 'endpoints', endpointIndex: 0, endpointField: 'name' },
    });
    expect(clusterTargetForPath('models.1.endpoints.0.path')).toMatchObject({
      tab: 'models',
      drawer: { index: 1, section: 'endpoints', endpointIndex: 0, endpointField: 'json' },
    });
    expect(clusterTargetForPath('models.0.pricing.unit')).toMatchObject({
      tab: 'models',
      drawer: { index: 0, section: 'pricing', pricingField: 'unit' },
    });
  });
});

describe('clusterTargetForPath · 非模型字段', () => {
  it('数组、连接、设置、预算与旧资源级价格', () => {
    expect(clusterTargetForPath('models')).toEqual({ tab: 'models', focus: 'model-add' });
    expect(clusterTargetForPath('baseUrl')).toEqual({
      tab: 'basic',
      connection: true,
      focus: 'baseUrl',
    });
    expect(clusterTargetForPath('thinkingPolicy')).toEqual({
      tab: 'basic',
      connection: true,
      focus: 'thinkingPolicy',
    });
    expect(clusterTargetForPath('name')).toEqual({
      tab: 'models',
      settings: true,
      focus: 'name',
    });
    expect(clusterTargetForPath('budget.dailyTokens')).toEqual({ tab: 'models' });
    expect(clusterTargetForPath('pricing.input')).toEqual({ tab: 'models' });
  });

  it('TTS 字段定位到基础信息 Tab 与 #tts-field-<name>', () => {
    expect(clusterTargetForPath('tts.provider')).toEqual({
      tab: 'basic',
      ttsField: 'provider',
    });
    expect(clusterTargetForPath('tts.protocol')).toEqual({
      tab: 'basic',
      ttsField: 'protocol',
    });
    expect(clusterTargetForPath('tts')).toEqual({ tab: 'basic', ttsField: 'provider' });
  });
});

describe('clusterErrorItems / firstClusterErrorPath', () => {
  it('遍历错误并带可读标签', () => {
    const errors = {
      baseUrl: { type: 'manual', message: '接口地址不能为空' },
      models: [{ mappings: [{ type: 'manual', message: '原始模型不能为空' }] }],
    } as unknown as FieldErrors<AiModelFormValues>;
    const items = clusterErrorItems(errors, rows);
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      field: 'baseUrl',
      label: '接口地址',
      message: '接口地址不能为空',
    });
    expect(items[1].field).toBe('models.0.mappings.0');
    expect(firstClusterErrorPath(errors)).toBe('baseUrl');
  });
});
