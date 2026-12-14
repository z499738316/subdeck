import { describe, expect, it } from 'vitest';
import {
  aiModelFormSchema,
  emptyRowPricing,
  validateBudgetForm,
  validateConnectionFields,
} from './schema';
import type { AiModelFormValues, AiModelRowValues } from './schema';
import { emptyRowBudget } from '@/lib/ai-model-budget';

function row(overrides: Partial<AiModelRowValues> = {}): AiModelRowValues {
  return {
    model: 'gpt-5',
    mappings: ['gpt-5'],
    enabled: true,
    type: '',
    pricing: emptyRowPricing(),
    budget: emptyRowBudget(),
    endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    ...overrides,
  };
}

function embeddingRow(overrides: Partial<AiModelRowValues> = {}): AiModelRowValues {
  return row({
    model: 'text-embedding-3',
    mappings: ['embed-alias'],
    type: 'embedding',
    endpoints: [{ name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
    ...overrides,
  });
}

function baseValues(overrides: Partial<AiModelFormValues> = {}): AiModelFormValues {
  return {
    name: 'GPT 主力',
    description: '',
    enabled: true,
    modelType: 'chat',
    baseUrl: 'https://api.example.com/v1',
    models: [row()],
    auth: 'auto',
    ...overrides,
  };
}

function issues(values: AiModelFormValues) {
  const result = aiModelFormSchema.safeParse(values);
  return result.success ? [] : result.error.issues;
}

function messages(values: AiModelFormValues): string[] {
  return issues(values).map((issue) => issue.message);
}

describe('AI 模型表单 schema · 合法值', () => {
  it('连接 + 模型行（含映射与端点 name）通过校验', () => {
    expect(aiModelFormSchema.safeParse(baseValues()).success).toBe(true);
  });

  it('0 模型集群合法（新建后先保存连接，稍后补模型）', () => {
    expect(aiModelFormSchema.safeParse(baseValues({ models: [] })).success).toBe(true);
  });

  it('旧字段不再存在于表单值', () => {
    const result = aiModelFormSchema.safeParse({
      ...baseValues(),
      capabilities: ['text'],
      typeConfigText: '{}',
      pricingMode: 'usage',
      allowPrivate: false,
      thinkingPolicy: 'auto',
    });
    // 未知字段被 zod 丢弃，不影响通过；关键是 schema 不再要求它们。
    expect(result.success).toBe(true);
  });
});

describe('AI 模型表单 schema · 映射（对外名）', () => {
  it('至少 1 个；空/超长/控制字符被拒', () => {
    expect(messages(baseValues({ models: [row({ mappings: [] })] }))).toContain(
      '每个模型至少保留 1 个对外名',
    );
    expect(messages(baseValues({ models: [row({ mappings: ['  '] })] }))).toContain(
      '原始模型不能为空',
    );
    expect(messages(baseValues({ models: [row({ mappings: ['a'.repeat(201)] })] }))).toContain(
      '原始模型不能超过 200 字',
    );
    expect(messages(baseValues({ models: [row({ mappings: ['a\nb'] })] }))).toContain(
      '原始模型不能包含换行或控制字符',
    );
  });

  it('同一模型数组内重复被拒并定位 models.<i>.mappings.<j>', () => {
    const result = aiModelFormSchema.safeParse(
      baseValues({ models: [row({ mappings: ['alias', 'alias'] })] }),
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some(
          (issue) =>
            issue.path.join('.') === 'models.0.mappings.1' &&
            issue.message.includes('该模型内对外名重复'),
        ),
      ).toBe(true);
    }
  });
});

describe('AI 模型表单 schema · 映射资源内唯一', () => {
  it('资源内跨模型重复被拒并定位第二个位置；跨类型同名也重复', () => {
    const result = aiModelFormSchema.safeParse(
      baseValues({
        models: [
          row({ model: 'up-a', mappings: ['alias-a'] }),
          embeddingRow({ model: 'up-b', mappings: ['alias-a'] }),
        ],
      }),
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(
        result.error.issues.some(
          (issue) =>
            issue.path.join('.') === 'models.1.mappings.0' &&
            issue.message === '与模型 1 的对外名重复',
        ),
      ).toBe(true);
    }
    // trim 后区分大小写：Alias-a 不与 alias-a 重复。
    expect(
      aiModelFormSchema.safeParse(
        baseValues({
          models: [
            row({ model: 'up-a', mappings: ['alias-a'] }),
            embeddingRow({ model: 'up-b', mappings: ['Alias-a'] }),
          ],
        }),
      ).success,
    ).toBe(true);
  });

  it('同一上游模型多个对外名合法；跨模型上游同名不报错', () => {
    expect(
      aiModelFormSchema.safeParse(
        baseValues({ models: [row({ model: 'up-a', mappings: ['a1', 'a2'] })] }),
      ).success,
    ).toBe(true);
    expect(
      aiModelFormSchema.safeParse(
        baseValues({
          models: [
            row({ model: 'up-same', mappings: ['a1'] }),
            embeddingRow({ model: 'up-same', mappings: ['b1'] }),
          ],
        }),
      ).success,
    ).toBe(true);
  });
});

describe('AI 模型表单 schema · 行端点', () => {
  it('端点可选：空数组不报错；数量与路径规则', () => {
    expect(
      aiModelFormSchema.safeParse(baseValues({ models: [row({ endpoints: [] })] })).success,
    ).toBe(true);
    expect(
      messages(
        baseValues({
          models: [
            row({
              endpoints: Array.from({ length: 17 }, (_, index) => ({
                name: `e-${index}`,
                type: `custom-${index}`,
                path: '/v1/chat/completions',
                method: 'POST' as const,
              })),
            }),
          ],
        }),
      ),
    ).toContain('对话模型最多 16 条端点');
    expect(
      messages(
        baseValues({
          models: [
            row({
              endpoints: [{ name: 'Chat', type: 'openai', path: 'v1/chat', method: 'POST' }],
            }),
          ],
        }),
      ),
    ).toContain('路径需以 / 开头');
    expect(
      messages(
        baseValues({
          models: [
            row({
              endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/chat?x=1', method: 'POST' }],
            }),
          ],
        }),
      ),
    ).toContain('端点路径不能包含查询串或锚点');
  });
});

describe('AI 模型表单 schema · 端点数量与兼容', () => {
  it('端点名称必填；非对话只允许 1 条且必须兼容', () => {
    expect(
      messages(
        baseValues({
          models: [
            row({
              endpoints: [{ name: '', type: 'openai', path: '/v1/chat', method: 'POST' }],
            }),
          ],
        }),
      ),
    ).toContain('端点名称不能为空');
    expect(
      messages(
        baseValues({
          models: [
            embeddingRow({
              endpoints: [
                { name: 'E', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
                { name: 'R', type: 'jina-rerank', path: '/v1/rerank', method: 'POST' },
              ],
            }),
          ],
        }),
      ),
    ).toContain('非对话模型只能有 1 条端点');
    expect(
      messages(
        baseValues({
          models: [
            embeddingRow({
              endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/chat', method: 'POST' }],
            }),
          ],
        }),
      ),
    ).toContain('端点类型与模型类型不兼容');
  });
});

describe('AI 模型表单 schema · 端点唯一性', () => {
  it('端点 name/type 行内唯一；跨行重复允许', () => {
    const duplicated = aiModelFormSchema.safeParse(
      baseValues({
        models: [
          row({
            endpoints: [
              { name: '主', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
              { name: '主', type: 'anthropic', path: '/v1/messages', method: 'POST' },
              { name: '备用', type: 'OpenAI', path: '/v1/chat/completions', method: 'POST' },
            ],
          }),
        ],
      }),
    );
    expect(duplicated.success).toBe(false);
    if (!duplicated.success) {
      const paths = duplicated.error.issues.map((issue) => issue.path.join('.'));
      expect(paths).toContain('models.0.endpoints.1.name');
      expect(paths).toContain('models.0.endpoints.2.type');
    }
    expect(
      aiModelFormSchema.safeParse(
        baseValues({
          models: [
            row({
              model: 'a',
              endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/a', method: 'POST' }],
            }),
            embeddingRow({ model: 'b', mappings: ['b'] }),
          ],
        }),
      ).success,
    ).toBe(true);
  });
});

describe('AI 模型表单 schema · 行价格', () => {
  it('仅 configured=true 时校验；chat 禁 per_unit', () => {
    expect(
      messages(
        baseValues({
          models: [
            row({
              pricing: { ...emptyRowPricing('chat'), configured: true, mode: 'per_unit' },
            }),
          ],
        }),
      ),
    ).toContain('对话模型不支持按单位计费，请使用按量、按次或表达式');
    // 未计费（configured=false）时不校验 per_unit。
    expect(
      messages(
        baseValues({
          models: [row({ pricing: { ...emptyRowPricing('chat'), mode: 'per_unit' } })],
        }),
      ),
    ).toEqual([]);
  });
});

describe('AI 模型表单 schema · 行价格单位与表达式', () => {
  it('按行有效类型校验单位与表达式，错误路径带 models.<i>.pricing', () => {
    const result = aiModelFormSchema.safeParse(
      baseValues({
        models: [
          embeddingRow({
            pricing: {
              ...emptyRowPricing('embedding'),
              configured: true,
              mode: 'per_unit',
              unit: 'images',
            },
          }),
          row({
            pricing: {
              ...emptyRowPricing('chat'),
              configured: true,
              mode: 'expression',
              expression: '',
            },
          }),
        ],
      }),
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path.join('.'));
      expect(paths).toContain('models.0.pricing.unit');
      expect(paths).toContain('models.1.pricing.expression');
    }
  });

  it('行 type 覆盖资源级类型：tts 行可 per_unit characters', () => {
    expect(
      aiModelFormSchema.safeParse(
        baseValues({
          modelType: 'chat',
          models: [
            row({
              model: 'tts-up',
              mappings: ['tts-alias'],
              type: 'tts',
              endpoints: [
                { name: 'Speech', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
              ],
              pricing: {
                ...emptyRowPricing('tts'),
                configured: true,
                mode: 'per_unit',
                unit: 'characters',
              },
            }),
          ],
        }),
      ).success,
    ).toBe(true);
  });
});

describe('AI 模型表单 schema · 连接与密钥', () => {
  it('baseUrl 只接受 http/https 且不能带账号密码', () => {
    expect(messages(baseValues({ baseUrl: 'ftp://api.example.com' }))).toContain(
      '接口地址只支持 http/https',
    );
    expect(messages(baseValues({ baseUrl: 'https://user:pass@api.example.com' }))).toContain(
      '接口地址不能包含账号密码',
    );
    expect(messages(baseValues({ baseUrl: 'https://api.example.com/v1' }))).toEqual([]);
  });
});

describe('AI 模型表单 schema · 测试连接', () => {
  it('测试连接只挑选连接字段与指定行 model/type/endpoints；映射/价格错误不阻止', () => {
    const issues = validateConnectionFields(baseValues({ baseUrl: 'ftp://api.example.com' }));
    expect(issues.map((issue) => issue.path)).toEqual(['baseUrl']);
    const emptyEndpoints = validateConnectionFields(
      baseValues({ models: [row({ endpoints: [] })] }),
      0,
    );
    expect(emptyEndpoints).toEqual([]);
    const mappingIssue = validateConnectionFields(
      baseValues({ models: [row({ mappings: ['a', 'a'] })] }),
      0,
    );
    expect(mappingIssue.some((issue) => issue.path.startsWith('models.0.mappings'))).toBe(false);
  });

  it('测试连接按指定行过滤模型/端点错误', () => {
    const values = baseValues({
      models: [row({ model: '' }), row({ model: '', endpoints: [] })],
    });
    const first = validateConnectionFields(values, 0);
    expect(first.some((issue) => issue.path === 'models.0.model')).toBe(true);
    expect(first.some((issue) => issue.path === 'models.1.model')).toBe(false);
    const second = validateConnectionFields(values, 1);
    expect(second.some((issue) => issue.path === 'models.1.model')).toBe(true);
    expect(second.some((issue) => issue.path === 'models.1.endpoints')).toBe(false);
    expect(second.some((issue) => issue.path === 'models.0.model')).toBe(false);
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
});

describe('预算校验 · 软阈值', () => {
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
