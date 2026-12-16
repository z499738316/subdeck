import { describe, expect, it } from 'vitest';
import {
  buildCreateInput,
  NEW_RESOURCE_DEFAULTS,
  newResourceSchema,
  type NewResourceValues,
} from './new-resource-schema';

function values(overrides: Partial<NewResourceValues> = {}): NewResourceValues {
  return { ...NEW_RESOURCE_DEFAULTS, name: '测试资源', ...overrides };
}

function ai(overrides: Partial<NewResourceValues> = {}): NewResourceValues {
  return values({
    kind: 'ai_model',
    name: '测试集群',
    baseUrl: 'https://api.example.com',
    apiKey: 'sk-test',
    ...overrides,
  });
}

function issuePaths(result: ReturnType<typeof newResourceSchema.safeParse>): string[] {
  return result.success ? [] : result.error.issues.map((issue) => String(issue.path[0] ?? ''));
}

function issueMessages(result: ReturnType<typeof newResourceSchema.safeParse>): string[] {
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe('newResourceSchema', () => {
  it('accepts a named resource of every creatable kind', () => {
    for (const kind of ['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw'] as const) {
      expect(newResourceSchema.safeParse(values({ kind })).success).toBe(true);
    }
  });

  it('rejects empty names and names over 80 characters', () => {
    expect(newResourceSchema.safeParse(values({ name: '   ' })).success).toBe(false);
    expect(newResourceSchema.safeParse(values({ name: 'x'.repeat(81) })).success).toBe(false);
  });

  it('validates the optional third-party URL', () => {
    expect(
      newResourceSchema.safeParse(values({ sourceUrl: 'https://example.com/a.json' })).success,
    ).toBe(true);
    expect(
      newResourceSchema.safeParse(values({ sourceUrl: 'ftp://example.com/a.json' })).success,
    ).toBe(false);
    expect(
      newResourceSchema.safeParse(values({ sourceUrl: 'https://user:pass@example.com/a.json' }))
        .success,
    ).toBe(false);
  });

  it('新建只需基础信息：名称、base URL 与密钥', () => {
    expect(newResourceSchema.safeParse(ai()).success).toBe(true);
    expect(issuePaths(newResourceSchema.safeParse(ai({ baseUrl: '' })))).toContain('baseUrl');
    expect(issuePaths(newResourceSchema.safeParse(ai({ baseUrl: 'not a url' })))).toContain(
      'baseUrl',
    );
    expect(issuePaths(newResourceSchema.safeParse(ai({ apiKey: '   ' })))).toContain('apiKey');
  });

  it('密钥文案统一，不再提交旧字段文案', () => {
    const emptyKey = issueMessages(newResourceSchema.safeParse(ai({ apiKey: '' })));
    expect(emptyKey).toContain('请填写密钥，或勾选「上游不需要鉴权」');
    expect(emptyKey.join('\n')).not.toContain('默认密钥');
    expect(issueMessages(newResourceSchema.safeParse(ai({ apiKey: 'x'.repeat(4097) })))).toContain(
      '密钥不能超过 4096 个字符',
    );
  });
});

describe('newResourceSchema · 无鉴权', () => {
  it('allows keyless clusters only when noAuth is checked', () => {
    expect(newResourceSchema.safeParse(ai({ noAuth: true, apiKey: '' })).success).toBe(true);
  });

  it('不再要求首个模型/类型字段', () => {
    const parsed = newResourceSchema.parse(ai());
    expect(parsed).not.toHaveProperty('model');
    expect(parsed).not.toHaveProperty('mapping');
    expect(parsed).not.toHaveProperty('modelType');
  });
});

describe('buildCreateInput · 非规则类型不发空 ruleType', () => {
  it.each(['tvbox_json', 'legado_book_source', 'opml', 'raw'] as const)(
    '%s 的创建 body 不含 ruleType/behavior/format',
    (kind) => {
      const payload = buildCreateInput(values({ kind }));
      expect(payload).toMatchObject({ kind, name: '测试资源', enabled: true });
      expect(payload).not.toHaveProperty('ruleType');
      expect(payload).not.toHaveProperty('behavior');
      expect(payload).not.toHaveProperty('format');
    },
  );

  it('规则类型发送合法 ruleType；只有代理规则带 behavior/format', () => {
    const proxy = buildCreateInput(
      values({ kind: 'rules', ruleType: 'proxy', behavior: 'domain', format: 'yaml' }),
    );
    expect(proxy).toMatchObject({
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'domain',
      format: 'yaml',
    });

    const replace = buildCreateInput(values({ kind: 'rules', ruleType: 'replace' }));
    expect(replace).toMatchObject({ kind: 'rules', ruleType: 'replace' });
    expect(replace).not.toHaveProperty('behavior');
    expect(replace).not.toHaveProperty('format');
  });

  it('OPML 新建提交空内容，避免 feeds:[] 被服务端拒绝', () => {
    expect(buildCreateInput(values({ kind: 'opml' }))).toMatchObject({
      kind: 'opml',
      content: '',
      sourceUrl: '',
    });
    expect(buildCreateInput(values({ kind: 'opml' }), '{"version":1,"feeds":[]}')).toMatchObject({
      content: '{"version":1,"feeds":[]}',
    });
  });
});

describe('buildCreateInput · 0 模型集群', () => {
  it('创建 payload 只落基础信息：models=[]、model 空、无端点/价格', () => {
    const payload = buildCreateInput(ai()).ai as Record<string, unknown>;
    expect(payload.baseUrl).toBe('https://api.example.com');
    expect(payload.model).toBe('');
    expect(payload.modelType).toBe('chat');
    expect(payload.models).toEqual([]);
    expect(payload.endpoints).toEqual([]);
    expect(payload.auth).toBe('auto');
    expect(payload).not.toHaveProperty('allowPrivate');
    expect(payload).not.toHaveProperty('capabilities');
    expect(payload).not.toHaveProperty('pricing');
    expect(payload).not.toHaveProperty('typeConfig');
    expect(payload.thinkingPolicy).toBe('auto');
  });

  it('Thinking 策略非法值被拒；指定值随创建 payload 提交', () => {
    const invalid = newResourceSchema.safeParse({ ...ai(), thinkingPolicy: 'sometimes' });
    expect(invalid.success).toBe(false);
    const payload = buildCreateInput(ai({ thinkingPolicy: 'never' })).ai as Record<string, unknown>;
    expect(payload.thinkingPolicy).toBe('never');
  });

  it('noAuth 不提交 apiKey；自动鉴权把密钥作为 apiKey 提交', () => {
    const noAuth = buildCreateInput(ai({ noAuth: true })).ai as Record<string, unknown>;
    expect(noAuth.auth).toBe('none');
    expect(noAuth).not.toHaveProperty('apiKey');
    const auto = buildCreateInput(ai()).ai as Record<string, unknown>;
    expect(auto.apiKey).toBe('sk-test');
    expect(auto.auth).toBe('auto');
  });
});
