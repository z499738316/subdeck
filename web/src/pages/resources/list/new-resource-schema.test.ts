import { describe, expect, it } from 'vitest';
import type { JsonObject } from '@/lib/api-types';
import {
  buildCreateInput,
  endpointForValues,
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
    name: '测试模型',
    model: 'gpt-4.1',
    baseUrl: 'https://api.example.com',
    apiKey: 'sk-test',
    ...overrides,
  });
}

function issuePaths(result: ReturnType<typeof newResourceSchema.safeParse>): string[] {
  return result.success ? [] : result.error.issues.map((issue) => String(issue.path[0] ?? ''));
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

  it('requires model, base URL and key for chat models', () => {
    expect(newResourceSchema.safeParse(ai()).success).toBe(true);
    expect(issuePaths(newResourceSchema.safeParse(ai({ model: '' })))).toContain('model');
    expect(issuePaths(newResourceSchema.safeParse(ai({ baseUrl: '' })))).toContain('baseUrl');
    expect(issuePaths(newResourceSchema.safeParse(ai({ baseUrl: 'not a url' })))).toContain(
      'baseUrl',
    );
    expect(issuePaths(newResourceSchema.safeParse(ai({ apiKey: '   ' })))).toContain('apiKey');
  });

  it('allows keyless models only when noAuth is checked', () => {
    expect(newResourceSchema.safeParse(ai({ noAuth: true, apiKey: '' })).success).toBe(true);
  });

  it('lets non-azure TTS providers omit baseUrl but requires it for azure', () => {
    expect(
      newResourceSchema.safeParse(ai({ modelType: 'tts', ttsProvider: 'openai', baseUrl: '' }))
        .success,
    ).toBe(true);
    expect(
      newResourceSchema.safeParse(ai({ modelType: 'tts', ttsProvider: 'azure', baseUrl: '' }))
        .success,
    ).toBe(false);
  });
});

describe('endpointForValues', () => {
  it('uses the selected chat endpoint path', () => {
    expect(endpointForValues(values({ modelType: 'chat', endpointType: 'openai' }))).toEqual({
      type: 'openai',
      path: '/v1/chat/completions',
      method: 'POST',
    });
    expect(endpointForValues(values({ modelType: 'chat', endpointType: 'anthropic' }))).toEqual({
      type: 'anthropic',
      path: '/v1/messages',
      method: 'POST',
    });
  });

  it('uses catalog presets for non-chat model types', () => {
    expect(endpointForValues(values({ modelType: 'embedding' }))).toEqual({
      type: 'embeddings',
      path: '/v1/embeddings',
      method: 'POST',
    });
    expect(endpointForValues(values({ modelType: 'image' }))).toEqual({
      type: 'image-generation',
      path: '/v1/images/generations',
      method: 'POST',
    });
  });
});

describe('buildCreateInput', () => {
  it('builds a rules payload with template content and no slug', () => {
    const input = buildCreateInput(values({ name: ' 我的规则 ', ruleType: 'proxy' }));
    expect(input).toMatchObject({
      name: '我的规则',
      kind: 'rules',
      ruleType: 'proxy',
      enabled: true,
    });
    expect(String(input.content)).toContain('代理规则');
    expect(input.slug).toBeUndefined();
  });

  it('prefers imported content and hides source for OPML', () => {
    const imported = buildCreateInput(
      values({ kind: 'raw', sourceUrl: 'https://example.com/a.txt' }),
      'imported-body',
    );
    expect(imported.content).toBe('imported-body');
    expect(imported.sourceUrl).toBe('https://example.com/a.txt');
    const opml = buildCreateInput(
      values({ kind: 'opml', sourceUrl: 'https://example.com/feeds.opml' }),
      '{"feeds":[]}',
    );
    expect(opml.sourceUrl).toBe('');
    expect(opml.ruleType).toBe('');
  });
});

describe('buildCreateInput for AI models', () => {
  it('builds the AI payload with endpoint, auth and thinking policy', () => {
    const input = buildCreateInput(
      ai({ endpointType: 'openai-response', allowPrivate: true, thinkingPolicy: 'always' }),
    );
    expect(input).toMatchObject({ name: '测试模型', kind: 'ai_model', enabled: true });
    expect(input.ai).toMatchObject({
      modelType: 'chat',
      model: 'gpt-4.1',
      baseUrl: 'https://api.example.com',
      auth: 'auto',
      allowPrivate: true,
      thinkingPolicy: 'always',
      endpoints: [{ type: 'openai-response', path: '/v1/responses', method: 'POST' }],
      capabilities: [],
      limits: {},
    });
    expect((input.ai as JsonObject).apiKey).toBe('sk-test');
  });

  it('omits the key and uses auth none for keyless models', () => {
    const input = buildCreateInput(ai({ noAuth: true, apiKey: '' }));
    const aiPayload = input.ai as JsonObject;
    expect(aiPayload.auth).toBe('none');
    expect(aiPayload.apiKey).toBeUndefined();
  });

  it('adds TTS typeConfig with provider and default voice', () => {
    const input = buildCreateInput(
      ai({
        modelType: 'tts',
        ttsProvider: 'azure',
        ttsVoice: 'alloy',
        baseUrl: 'https://tts.example.com',
      }),
    );
    expect((input.ai as JsonObject).typeConfig).toEqual({
      provider: 'azure',
      defaultVoice: 'alloy',
    });
  });
});
