import { describe, expect, it } from 'vitest';
import {
  aiModelFormSchema,
  validateBudgetForm,
  validateConnectionFields,
  validateKeyRequirement,
} from './schema';
import type { AiModelFormValues } from './schema';

function baseValues(overrides: Partial<AiModelFormValues> = {}): AiModelFormValues {
  return {
    name: 'GPT 主力',
    description: '',
    enabled: true,
    modelType: 'chat',
    capabilities: ['text', 'stream'],
    endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    baseUrl: 'https://api.example.com/v1',
    model: 'gpt-5',
    auth: 'auto',
    allowPrivate: false,
    thinkingPolicy: 'auto',
    apiKey: 'sk-valid-key',
    clearKey: false,
    typeConfigText: '{}',
    pricingMode: 'usage',
    pricingExpression: '',
    pricingInput: '2',
    pricingOutput: '8',
    pricingCacheWrite: '',
    pricingCacheRead: '',
    pricingRequest: '',
    pricingMultiplier: '1',
    pricingUnit: 'tokens',
    pricingUnitSize: '1000000',
    pricingUnitPrice: '',
    pricingConfigured: true,
    ...overrides,
  };
}

function messages(values: AiModelFormValues): string[] {
  const result = aiModelFormSchema.safeParse(values);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe('AI 模型表单 schema', () => {
  it('合法表单通过校验', () => {
    expect(aiModelFormSchema.safeParse(baseValues()).success).toBe(true);
  });

  it('端点数量、路径与类型受约束', () => {
    expect(messages(baseValues({ endpoints: [] }))).toContain('请至少添加一个端点');
    expect(
      messages(
        baseValues({
          endpoints: Array.from({ length: 17 }, (_, index) => ({
            type: `custom-${index}`,
            path: '/v1/chat/completions',
            method: 'POST' as const,
          })),
        }),
      ).some((message) => message.includes('最多只能配置')),
    ).toBe(true);
    expect(
      messages(
        baseValues({
          endpoints: [{ type: 'volc-tts', path: '/v1/audio/speech', method: 'POST' }],
        }),
      ).some((message) => message.includes('volc-tts 已停用')),
    ).toBe(true);
    expect(
      messages(
        baseValues({
          endpoints: [{ type: 'openai', path: 'https://api.example.com/v1/chat', method: 'POST' }],
        }),
      ),
    ).toContain('端点路径不能包含协议');
    expect(
      messages(
        baseValues({
          endpoints: [{ type: 'openai', path: '/v1/chat?x=1', method: 'POST' }],
        }),
      ),
    ).toContain('端点路径不能包含查询串或锚点');
  });
});

describe('AI 模型表单 schema · 类型与能力', () => {
  it('非对话类型只允许一个且语义匹配的端点', () => {
    expect(
      messages(
        baseValues({
          modelType: 'embedding',
          capabilities: ['text'],
          endpoints: [
            { type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
            { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
          ],
        }),
      ).some((message) => message.includes('只允许 1 个端点')),
    ).toBe(true);
    expect(
      messages(
        baseValues({
          modelType: 'embedding',
          capabilities: ['text'],
          endpoints: [{ type: 'chat', path: '/v1/chat/completions', method: 'POST' }],
        }),
      ).some((message) => message.includes('不允许端点语义')),
    ).toBe(true);
  });

  it('能力必须属于模型类型', () => {
    expect(
      messages(
        baseValues({
          modelType: 'embedding',
          capabilities: ['vision'],
          endpoints: [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
        }),
      ).some((message) => message.includes('不支持能力')),
    ).toBe(true);
  });
});

describe('AI 模型表单 schema · 连接与计费', () => {
  it('baseUrl 只接受 http/https 且不能带账号密码', () => {
    expect(messages(baseValues({ baseUrl: 'ftp://api.example.com' }))).toContain(
      '接口地址只支持 http/https',
    );
    expect(messages(baseValues({ baseUrl: 'https://user:pass@api.example.com' }))).toContain(
      '接口地址不能包含账号密码',
    );
    expect(messages(baseValues({ baseUrl: 'https://api.example.com/v1' }))).toEqual([]);
  });

  it('API Key 不允许空白；清除 Key 必须无鉴权且不能同时提交', () => {
    expect(messages(baseValues({ apiKey: 'sk bad key' }))).toContain('API Key 不能包含空白字符');
    const cleared = baseValues({ clearKey: true, apiKey: '' });
    expect(messages(cleared)).toContain('清除 API Key 前请先选择「上游不需要鉴权」');
    expect(messages(baseValues({ clearKey: true, auth: 'none' }))).toContain(
      '不能同时保存并清除 API Key',
    );
    expect(validateKeyRequirement(baseValues({ apiKey: '' }), false)).toContainEqual({
      path: 'apiKey',
      message: '请填写 API Key，或选择「上游不需要鉴权」',
    });
    expect(validateKeyRequirement(baseValues(), true)).toEqual([]);
  });

  it('计费模式与计费单位按模型类型校验', () => {
    expect(messages(baseValues({ pricingMode: 'per_unit' }))).toContain(
      '对话模型不支持按单位计费，请使用按量、按次或表达式',
    );
    expect(messages(baseValues({ pricingMode: 'expression', pricingExpression: '' }))).toContain(
      '表达式计费启用后必须填写表达式',
    );
    expect(
      messages(
        baseValues({
          modelType: 'embedding',
          capabilities: ['text'],
          endpoints: [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
          pricingMode: 'per_unit',
          pricingUnit: 'images',
        }),
      ),
    ).toContain('计费单位与模型类型不兼容');
  });
});

describe('AI 模型表单 schema · 配置与连接测试', () => {
  it('TTS 必须有供应商且格式受供应商支持', () => {
    const tts = (typeConfigText: string) =>
      baseValues({
        modelType: 'tts',
        capabilities: ['text', 'audio_out'],
        endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
        pricingMode: 'per_unit',
        pricingUnit: 'characters',
        pricingUnitSize: '10000',
        typeConfigText,
      });
    expect(messages(tts('{}'))).toContain('TTS 必须选择上游供应商（typeConfig.provider）');
    expect(messages(tts('{"provider":"openai","format":"xyz"}'))).toContain(
      '格式「xyz」不受 OpenAI 支持',
    );
    expect(messages(tts('{"provider":"openai","format":"mp3"}'))).toEqual([]);
  });

  it('类型配置必须是 JSON 对象', () => {
    expect(messages(baseValues({ typeConfigText: '[1,2]' }))).toContain(
      '类型专属配置必须是 JSON 对象',
    );
    expect(messages(baseValues({ typeConfigText: '{bad}' })).some((m) => m.includes('JSON'))).toBe(
      true,
    );
  });

  it('测试连接只挑选连接字段错误，并单独校验 Key 要求', () => {
    const issues = validateConnectionFields(
      baseValues({ baseUrl: 'ftp://api.example.com', pricingInput: 'abc' }),
      true,
    );
    expect(issues.map((issue) => issue.path)).toEqual(['baseUrl']);
    const missingKey = validateConnectionFields(baseValues({ apiKey: '' }), false);
    expect(missingKey).toContainEqual({
      path: 'apiKey',
      message: '请填写 API Key，或选择「上游不需要鉴权」',
    });
  });
});

describe('预算校验', () => {
  it('Token 与费用限额边界', () => {
    const valid = {
      enabled: true,
      dailyTokens: '1000',
      monthlyTokens: '',
      dailyCost: '1.5',
      monthlyCost: '',
      softPercent: '80',
      hardAction: 'reject' as const,
    };
    expect(validateBudgetForm(valid)).toEqual({});
    expect(validateBudgetForm({ ...valid, dailyTokens: '1.5' }).dailyTokens).toContain('整数');
    expect(validateBudgetForm({ ...valid, dailyTokens: '-1' }).dailyTokens).toContain('整数');
    expect(validateBudgetForm({ ...valid, dailyCost: '0.0000001' }).dailyCost).toBe(
      '费用限额最多 6 位小数',
    );
  });

  it('软阈值限定 50–95 的整数', () => {
    const base = {
      enabled: false,
      dailyTokens: '',
      monthlyTokens: '',
      dailyCost: '',
      monthlyCost: '',
      softPercent: '80',
      hardAction: 'warn' as const,
    };
    expect(validateBudgetForm(base)).toEqual({});
    expect(validateBudgetForm({ ...base, softPercent: '49' }).softPercent).toContain('50–95');
    expect(validateBudgetForm({ ...base, softPercent: '96' }).softPercent).toContain('50–95');
    expect(validateBudgetForm({ ...base, softPercent: '80.5' }).softPercent).toContain('50–95');
  });
});
