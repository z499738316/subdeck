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
    thinkingPolicy: 'auto',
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

  it('Thinking 策略为三值枚举：auto/always/never 合法，其余被拒', () => {
    for (const thinkingPolicy of ['auto', 'always', 'never'] as const) {
      expect(aiModelFormSchema.safeParse(baseValues({ thinkingPolicy })).success).toBe(true);
    }
    const invalid = aiModelFormSchema.safeParse({
      ...baseValues(),
      thinkingPolicy: 'sometimes',
    });
    expect(invalid.success).toBe(false);
    if (!invalid.success) {
      expect(invalid.error.issues.some((issue) => issue.path.join('.') === 'thinkingPolicy')).toBe(
        true,
      );
    }
  });

  it('未知旧字段被 zod 丢弃，不影响通过', () => {
    const result = aiModelFormSchema.safeParse({
      ...baseValues(),
      capabilities: ['text'],
      typeConfigText: '{}',
      pricingMode: 'usage',
      allowPrivate: false,
    });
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
          tts: { provider: 'openai' },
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

function ttsValues(
  overrides: Partial<NonNullable<AiModelFormValues['tts']>> = {},
): NonNullable<AiModelFormValues['tts']> {
  return { provider: 'openai', ...overrides };
}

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

describe('AI 模型表单 schema · TTS provider', () => {
  it('仅 TTS 资源/含 TTS 行资源校验 provider；非 TTS 忽略 tts', () => {
    const ttsResource = baseValues({ modelType: 'tts', models: [], tts: undefined });
    expect(issues(ttsResource)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ['tts', 'provider'],
          message: '请选择上游供应商',
        }),
      ]),
    );
    expect(issues(baseValues({ modelType: 'tts', models: [], tts: ttsValues() }))).toEqual([]);
    expect(
      issues(baseValues({ modelType: 'tts', models: [], tts: ttsValues({ provider: 'unknown' }) })),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ['tts', 'provider'],
          message: '请选择上游供应商',
        }),
      ]),
    );
    expect(
      aiModelFormSchema.safeParse(
        baseValues({ tts: ttsValues({ provider: 'invalid', format: 'bad' }) }),
      ).success,
    ).toBe(true);
    expect(
      issues(
        baseValues({
          modelType: 'chat',
          tts: ttsValues({ provider: 'invalid' }),
          models: [row({ type: 'tts', model: 'tts-up', mappings: ['tts-alias'] })],
        }),
      ).some((issue) => issue.path[0] === 'tts'),
    ).toBe(true);
  });
});

describe('AI 模型表单 schema · TTS 默认音色', () => {
  it('默认音色 ≤128 字符且无控制字符', () => {
    expect(
      aiModelFormSchema.safeParse(baseValues({ modelType: 'tts', models: [], tts: ttsValues() }))
        .success,
    ).toBe(true);
    expect(
      aiModelFormSchema.safeParse(
        baseValues({
          modelType: 'tts',
          models: [],
          tts: ttsValues({ defaultVoice: 'a'.repeat(128) }),
        }),
      ).success,
    ).toBe(true);
    expect(
      messages(
        baseValues({
          modelType: 'tts',
          models: [],
          tts: ttsValues({ defaultVoice: 'a'.repeat(129) }),
        }),
      ),
    ).toContain('默认音色不能超过 128 个字符');
    expect(
      messages(
        baseValues({
          modelType: 'tts',
          models: [],
          tts: ttsValues({ defaultVoice: 'a\nb' }),
        }),
      ),
    ).toContain('默认音色不能包含控制字符');
  });
});

describe('AI 模型表单 schema · TTS 默认格式', () => {
  it('format 按 provider 白名单校验；不适用字段不校验', () => {
    expect(
      aiModelFormSchema.safeParse(
        baseValues({ modelType: 'tts', models: [], tts: ttsValues({ format: 'opus' }) }),
      ).success,
    ).toBe(true);
    const minimax = messages(
      baseValues({
        modelType: 'tts',
        models: [],
        tts: ttsValues({ provider: 'minimax', format: 'opus' }),
      }),
    );
    expect(minimax).toContain('默认格式不受当前供应商支持，请重新选择');
    expect(
      aiModelFormSchema.safeParse(
        baseValues({
          modelType: 'tts',
          models: [],
          tts: ttsValues({
            provider: 'volcengine-v3',
            format: 'ogg_opus',
            protocol: 'http-chunked',
          }),
        }),
      ).success,
    ).toBe(true);
    expect(
      messages(
        baseValues({
          modelType: 'tts',
          models: [],
          tts: ttsValues({ provider: 'volcengine-v3', format: 'aac' }),
        }),
      ),
    ).toContain('默认格式不受当前供应商支持，请重新选择');
    expect(
      aiModelFormSchema.safeParse(
        baseValues({
          modelType: 'tts',
          models: [],
          tts: ttsValues({ provider: 'openai', sampleRate: '12345' }),
        }),
      ).success,
    ).toBe(true);
  });
});

describe('AI 模型表单 schema · TTS 条件字段', () => {
  it('v3/v1/azure 条件字段校验与 sse 拒绝', () => {
    const v3Issue = (overrides: NonNullable<AiModelFormValues['tts']>) =>
      messages(baseValues({ modelType: 'tts', models: [], tts: ttsValues(overrides) }));
    expect(v3Issue({ provider: 'minimax', sampleRate: '12345' })).toContain(
      '采样率不受支持，请重新选择',
    );
    expect(v3Issue({ provider: 'volcengine-v3', authMode: 'bad' })).toContain(
      '鉴权模式不受支持，请重新选择',
    );
    expect(v3Issue({ provider: 'volcengine-v3', resourceId: 'bad id' })).toContain(
      'Resource ID 只能包含字母、数字、点、下划线、短横线，最长 64 个字符',
    );
    expect(v3Issue({ provider: 'volcengine-v3', protocol: 'sse' })).toContain(
      '当前协议 sse 本版本不支持，请选择 http-chunked 后保存。',
    );
    expect(v3Issue({ provider: 'volcengine-v1', cluster: 'bad cluster' })).toContain(
      'Cluster 只能包含字母、数字、点、下划线、短横线，最长 64 个字符',
    );
    expect(v3Issue({ provider: 'azure', apiVersion: 'bad version' })).toContain(
      'api-version 格式应类似 2024-02-15-preview',
    );
    expect(
      aiModelFormSchema.safeParse(
        baseValues({
          modelType: 'tts',
          models: [],
          tts: ttsValues({ provider: 'volcengine-v3', protocol: 'http-chunked' }),
        }),
      ).success,
    ).toBe(true);
  });
});

describe('AI 模型表单 schema · 纯 TTS 接口地址', () => {
  it('Azure 必填资源域名；其他 provider 可留空；混合/非 TTS 仍必填', () => {
    expect(
      messages(
        baseValues({
          modelType: 'tts',
          models: [],
          baseUrl: '',
          tts: ttsValues({ provider: 'azure' }),
        }),
      ),
    ).toContain('Azure 需要填写资源域名');
    for (const provider of ['openai', 'volcengine-v1', 'volcengine-v3', 'minimax']) {
      expect(
        aiModelFormSchema.safeParse(
          baseValues({
            modelType: 'tts',
            models: [],
            baseUrl: '',
            tts: ttsValues({ provider }),
          }),
        ).success,
        provider,
      ).toBe(true);
    }
    expect(
      messages(
        baseValues({
          modelType: 'chat',
          baseUrl: '',
          models: [row(), row({ type: 'tts', model: 'tts-up', mappings: ['tts-up'] })],
          tts: ttsValues({ provider: 'openai' }),
        }),
      ),
    ).toContain('接口地址不能为空');
    expect(messages(baseValues({ baseUrl: '' }))).toContain('接口地址不能为空');
    expect(
      messages(
        baseValues({
          modelType: 'tts',
          models: [],
          baseUrl: 'ftp://api.example.com',
          tts: ttsValues({ provider: 'openai' }),
        }),
      ),
    ).toContain('接口地址只支持 http/https');
  });
});

describe('AI 模型表单 schema · 纯 TTS 测试连接', () => {
  it('测试连接对纯 TTS 可默认地址 provider 不因空接口地址阻断', () => {
    expect(
      validateConnectionFields(
        baseValues({
          modelType: 'tts',
          models: [],
          baseUrl: '',
          tts: ttsValues({ provider: 'openai' }),
        }),
      ),
    ).toEqual([]);
    expect(
      validateConnectionFields(
        baseValues({
          modelType: 'tts',
          models: [],
          baseUrl: '',
          tts: ttsValues({ provider: 'azure' }),
        }),
      ).map((issue) => issue.path),
    ).toEqual(['baseUrl']);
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
