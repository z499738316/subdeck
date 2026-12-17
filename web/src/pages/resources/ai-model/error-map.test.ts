import { describe, expect, it } from 'vitest';
import type { FieldErrors } from 'react-hook-form';
import type { AiModelFormValues } from './schema';
import {
  fieldKeyForPath,
  flattenFormErrors,
  mapServerFieldPath,
  sectionForField,
} from './error-map';

describe('编辑器错误映射 · 服务端路径', () => {
  it('服务端 ai.models.<i>.mappings/endpoints/pricing 原样映射到行字段', () => {
    expect(mapServerFieldPath('ai.models.0.model')).toBe('models.0.model');
    expect(mapServerFieldPath('ai.models.1.mappings.0')).toBe('models.1.mappings.0');
    expect(mapServerFieldPath('ai.models.1.endpoints.2.path')).toBe('models.1.endpoints.2.path');
    expect(mapServerFieldPath('ai.models.0.pricing.unit')).toBe('models.0.pricing.unit');
    expect(mapServerFieldPath('ai.models.1.type')).toBe('models.1.type');
    expect(mapServerFieldPath('ai.models.1.enabled')).toBe('models.1.enabled');
  });

  it('兜底映射与已删除字段', () => {
    expect(mapServerFieldPath('ai.models')).toBe('models');
    expect(mapServerFieldPath('models.3.unknownField')).toBe('models.3');
    expect(mapServerFieldPath('ai.model')).toBe('models.0.model');
    expect(mapServerFieldPath('ai.budget.dailyTokens')).toBeNull();
    expect(mapServerFieldPath('ai.capabilities')).toBeNull();
    expect(mapServerFieldPath('ai.typeConfig.provider')).toBe('tts.provider');
    expect(mapServerFieldPath('typeConfig.format')).toBe('tts.format');
    expect(mapServerFieldPath('ai.typeConfig.protocol')).toBe('tts.protocol');
    expect(mapServerFieldPath('ai.typeConfig')).toBe('tts');
    expect(mapServerFieldPath('ai.typeConfig.unknown')).toBeNull();
    expect(mapServerFieldPath('ai.pricing.input')).toBeNull();
    expect(mapServerFieldPath('ai.endpoints')).toBe('models.0.endpoints');
    expect(mapServerFieldPath('ai.thinkingPolicy')).toBe('thinkingPolicy');
  });
});

describe('编辑器错误映射 · 分区与标签', () => {
  it('行错误分区与字段 key', () => {
    expect(sectionForField('models.0.model')).toBe('models');
    expect(sectionForField('models.0.mappings.1')).toBe('models');
    expect(sectionForField('mappings.0')).toBe('mappings');
    expect(sectionForField('baseUrl')).toBe('basic');
    expect(sectionForField('thinkingPolicy')).toBe('basic');
    expect(fieldKeyForPath('models.0.model')).toBeNull();
    expect(fieldKeyForPath('models.0.mappings.0')).toBeNull();
    expect(fieldKeyForPath('baseUrl')).toBe('baseUrl');
    expect(fieldKeyForPath('thinkingPolicy')).toBe('thinkingPolicy');
  });
});

describe('编辑器错误映射 · 摘要标签', () => {
  it('摘要标签含上游名/对外名/端点字段/价格字段', () => {
    const values = {
      models: [
        { model: 'glm-4.6-upstream', mappings: ['alias-a'] },
        { model: 'embed-up', mappings: ['embed'] },
      ],
    } as unknown as AiModelFormValues;
    const errors = {
      models: [
        {
          model: { type: 'manual', message: '模型名称不能为空' },
          mappings: [{}, { type: 'manual', message: '与模型 1 的对外名重复' }],
          endpoints: [{}, { path: { type: 'manual', message: '路径需以 / 开头' } }],
          pricing: { unit: { type: 'manual', message: '计费单位与模型类型不兼容' } },
        },
        { mappings: [{ type: 'manual', message: '对外名不能为空' }] },
      ],
      baseUrl: { type: 'manual', message: '接口地址不能为空' },
    } as unknown as FieldErrors<AiModelFormValues>;
    expect(flattenFormErrors(errors, values)).toEqual(
      expect.arrayContaining([
        {
          field: 'models.0.model',
          label: '模型 1（glm-4.6-upstream） · 上游模型名',
          message: '模型名称不能为空',
        },
        {
          field: 'models.0.mappings.1',
          label: '模型 1（glm-4.6-upstream） · 对外名 2',
          message: '与模型 1 的对外名重复',
        },
        {
          field: 'models.0.endpoints.1.path',
          label: '模型 1（glm-4.6-upstream） · 端点 2 · 路径',
          message: '路径需以 / 开头',
        },
        {
          field: 'models.0.pricing.unit',
          label: '模型 1（glm-4.6-upstream） · 价格 · 计费单位',
          message: '计费单位与模型类型不兼容',
        },
        {
          field: 'models.1.mappings.0',
          label: '模型 2（embed-up） · 对外名 1',
          message: '对外名不能为空',
        },
        { field: 'baseUrl', label: '接口地址', message: '接口地址不能为空' },
      ]),
    );
  });
});

describe('编辑器错误映射 · TTS 字段', () => {
  it('tts 错误归入基础信息并以「TTS 上游配置 · 字段」展示', () => {
    expect(sectionForField('tts.provider')).toBe('basic');
    const errors = {
      tts: {
        provider: { type: 'manual', message: '请选择上游供应商' },
        format: { type: 'manual', message: '默认格式不受当前供应商支持，请重新选择' },
      },
    } as unknown as FieldErrors<AiModelFormValues>;
    expect(flattenFormErrors(errors)).toEqual([
      {
        field: 'tts.provider',
        label: 'TTS 上游配置 · 上游供应商',
        message: '请选择上游供应商',
      },
      {
        field: 'tts.format',
        label: 'TTS 上游配置 · 默认格式',
        message: '默认格式不受当前供应商支持，请重新选择',
      },
    ]);
  });
});

describe('编辑器错误映射 · 数组级标签', () => {
  it('数组级端点/价格错误标签', () => {
    const errors = {
      models: [
        {
          endpoints: { type: 'manual', message: '每个模型至少需要 1 个端点' },
          pricing: { type: 'manual', message: '价格格式不正确' },
        },
      ],
    } as unknown as FieldErrors<AiModelFormValues>;
    expect(flattenFormErrors(errors)).toEqual([
      {
        field: 'models.0.endpoints',
        label: '模型 1（未填写） · 端点',
        message: '每个模型至少需要 1 个端点',
      },
      { field: 'models.0.pricing', label: '模型 1（未填写） · 价格', message: '价格格式不正确' },
    ]);
  });
});

describe('编辑器错误映射 · Thinking 策略', () => {
  it('thinkingPolicy 错误归入摘要标签 Thinking 策略', () => {
    const errors = {
      thinkingPolicy: { type: 'server', message: '未知的 thinking 策略' },
    } as unknown as FieldErrors<AiModelFormValues>;
    expect(flattenFormErrors(errors)).toEqual([
      { field: 'thinkingPolicy', label: 'Thinking 策略', message: '未知的 thinking 策略' },
    ]);
  });
});
