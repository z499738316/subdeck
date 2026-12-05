import { describe, expect, it } from 'vitest';
import type { AiModelEntry } from '@/lib/ai-models';
import type { ResourceSummary } from '@/lib/contracts/generated';
import type { ResourceAi } from '@/lib/contracts/generated';
import type { ResourceKind } from '@/lib/types';
import {
  aiModelCountText,
  aiModelTypeLabel,
  endpointShortList,
  formatResourceStats,
  kindCode,
  resourceAddress,
  resourceFacts,
  resourceSubtitle,
  sourceSummary,
} from './resource-stats';

function makeResource(
  partial: Partial<ResourceSummary> & { id: number; kind: ResourceKind },
): ResourceSummary {
  return {
    slug: `r-${partial.id}`,
    name: `资源 ${partial.id}`,
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 21600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: null,
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    stats: {},
    ...partial,
  } as ResourceSummary;
}

function ai(partial: Partial<ResourceAi>): ResourceAi {
  return {
    protocol: 'anthropic',
    endpoints: [{ name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    baseUrl: 'https://api.example.com',
    model: 'legacy-model',
    modelType: 'chat',
    capabilities: ['text'],
    typeConfig: {},
    limits: {},
    auth: 'auto',
    thinkingPolicy: 'auto',
    hasKey: true,
    budget: null,
    pricing: {
      mode: 'usage',
      expression: '',
      input: 0,
      output: 0,
      cacheWrite: 0,
      cacheRead: 0,
      request: 0,
      multiplier: 1,
      configured: true,
    },
    ...partial,
  };
}

function models(entries: Array<Partial<AiModelEntry>>): AiModelEntry[] {
  return entries.map((entry) => ({
    model: 'up',
    mappings: ['up'],
    enabled: true,
    type: '',
    ...entry,
  }));
}

describe('kindCode', () => {
  it('uses rule subtypes and AI model types', () => {
    expect(kindCode(makeResource({ id: 1, kind: 'rules', ruleType: 'proxy' }))).toBe('RULE/PROXY');
    expect(kindCode(makeResource({ id: 2, kind: 'rules', ruleType: 'replace' }))).toBe(
      'RULE/REPLACE',
    );
    expect(kindCode(makeResource({ id: 3, kind: 'ai_model', ai: ai({}) }))).toBe('AI/CHAT');
    expect(kindCode(makeResource({ id: 4, kind: 'legado_book_source' }))).toBe('BOOKSOURCE');
  });
});

describe('formatResourceStats', () => {
  it('formats rule stats', () => {
    const proxy = makeResource({
      id: 1,
      kind: 'rules',
      ruleType: 'proxy',
      stats: { entries: 12, bytes: 2048 },
    });
    expect(formatResourceStats(proxy)).toBe('12 条规则 · 2.0 KB');
    const replace = makeResource({
      id: 2,
      kind: 'rules',
      ruleType: 'replace',
      stats: { rules: 2, duplicates: 1, missingName: 0, bytes: 512 },
    });
    expect(formatResourceStats(replace)).toContain('2 条净化规则');
    expect(formatResourceStats(replace)).toContain('1 个重复');
  });

  it('formats other kinds', () => {
    expect(
      formatResourceStats(
        makeResource({ id: 3, kind: 'tvbox_json', stats: { multiRepo: true, urls: 3, bytes: 10 } }),
      ),
    ).toContain('多仓 · 3 个单资源');
    expect(
      formatResourceStats(
        makeResource({ id: 4, kind: 'opml', stats: { feeds: 5, categories: 2 } }),
      ),
    ).toBe('5 个订阅 · 2 个分类');
    expect(
      formatResourceStats(
        makeResource({ id: 5, kind: 'ai_model', ai: ai({ model: 'm1', hasKey: false }) }),
      ),
    ).toBe('1 个模型 · 1 个对外名 · Anthropic · 未配置密钥');
  });
});

describe('formatResourceStats AI · 模型与对外名', () => {
  it('N 个模型 · M 个对外名；全停用标记；无行显示未配置模型', () => {
    const twoModels = makeResource({
      id: 10,
      kind: 'ai_model',
      ai: ai({
        models: models([
          { model: 'glm-up', mappings: ['glm-4.6', 'glm-4.6-alias'] },
          { model: 'text-embedding-3', mappings: ['embed'], type: 'embedding' },
        ]),
      }),
    });
    expect(formatResourceStats(twoModels)).toBe(
      '2 个模型 · 3 个对外名 · Anthropic / Embeddings · 已配置密钥',
    );
    expect(aiModelCountText(twoModels)).toBe('2 个模型 · 3 个对外名');

    const allDisabled = makeResource({
      id: 11,
      kind: 'ai_model',
      ai: ai({
        hasKey: false,
        models: models([
          { model: 'a', mappings: ['a1'], enabled: false },
          { model: 'b', mappings: ['b1'], enabled: false },
        ]),
      }),
    });
    expect(formatResourceStats(allDisabled)).toBe(
      '2 个模型 · 2 个对外名（全部停用） · Anthropic · 未配置密钥',
    );

    const empty = makeResource({
      id: 14,
      kind: 'ai_model',
      ai: ai({ model: '', models: [], hasKey: false }),
    });
    expect(formatResourceStats(empty)).toBe('未配置模型 · Anthropic · 未配置密钥');
  });
});

describe('aiModelTypeLabel', () => {
  it('keeps the single-type label and summarizes multiple types', () => {
    expect(aiModelTypeLabel(makeResource({ id: 20, kind: 'ai_model', ai: ai({}) }))).toBe('对话');
    expect(
      aiModelTypeLabel(
        makeResource({
          id: 21,
          kind: 'ai_model',
          ai: ai({ models: models([{ model: 'a' }, { model: 'b', type: 'embedding' }]) }),
        }),
      ),
    ).toBe('对话 / 向量');
    expect(
      aiModelTypeLabel(
        makeResource({
          id: 22,
          kind: 'ai_model',
          ai: ai({
            models: models([
              { model: 'a' },
              { model: 'b', type: 'embedding' },
              { model: 'c', type: 'tts' },
              { model: 'd', type: 'image' },
            ]),
          }),
        }),
      ),
    ).toBe('多类型（4）');
    // 没有模型行时回退资源级类型，保持旧行为。
    expect(
      aiModelTypeLabel(
        makeResource({ id: 23, kind: 'ai_model', ai: ai({ model: '', models: [] }) }),
      ),
    ).toBe('对话');
  });
});

describe('AI helpers', () => {
  it('lists endpoint shorts from row endpoints and display path', () => {
    expect(endpointShortList(ai({ model: '', endpoints: [] }))).toBe('Anthropic');
    expect(
      endpointShortList(
        ai({
          model: '',
          models: models([
            {
              model: 'chat-a',
              mappings: ['a'],
              endpoints: [
                { name: 'Chat', type: 'anthropic', path: '/v1/messages', method: 'POST' },
              ],
            },
            {
              model: 'chat-b',
              mappings: ['b'],
              endpoints: [
                { name: 'OpenAI', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
              ],
            },
          ]),
          endpoints: [],
        }),
      ),
    ).toBe('Anthropic / OpenAI');
    expect(
      endpointShortList(
        ai({
          endpoints: [
            { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
            { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
          ],
          models: models([
            { model: 'chat-a', mappings: ['a'] },
            { model: 'embed', mappings: ['e'], type: 'embedding' },
          ]),
        }),
      ),
    ).toBe('Anthropic / Embeddings');
  });
});

describe('resourceAddress 表格地址列', () => {
  it('AI 行用主机名+路径（无协议/参数），空地址显示未填写接口地址', () => {
    expect(
      resourceAddress(
        makeResource({
          id: 6,
          kind: 'ai_model',
          ai: ai({ baseUrl: 'https://api.example.com/v1', model: 'm1' }),
        }),
      ),
    ).toEqual({ text: 'api.example.com/v1', title: 'api.example.com/v1' });

    expect(
      resourceAddress(
        makeResource({
          id: 7,
          kind: 'ai_model',
          ai: ai({ baseUrl: 'https://user:pw@api.example.com/v1?key=secret#frag' }),
        }),
      ),
    ).toEqual({ text: 'api.example.com/v1', title: 'api.example.com/v1' });

    expect(
      resourceAddress(
        makeResource({ id: 9, kind: 'ai_model', ai: ai({ baseUrl: '  ', model: '' }) }),
      ),
    ).toEqual({ text: '未填写接口地址', title: '未填写接口地址' });
  });

  it('非 AI 行显示聚合页创建与固定说明', () => {
    expect(resourceAddress(makeResource({ id: 10, kind: 'raw' }))).toEqual({
      text: '聚合页创建',
      title: '资源只作为聚合来源；公开链接在聚合页创建后生成。',
    });
  });
});

describe('resourceSubtitle 标题副标题', () => {
  it('AI 与表格/卡片同口径：只出主机名+路径，不带 userinfo/query/fragment', () => {
    expect(
      resourceSubtitle(
        makeResource({
          id: 81,
          kind: 'ai_model',
          ai: ai({ baseUrl: 'https://api.example.com/v1?key=secret#frag' }),
        }),
      ),
    ).toBe('api.example.com/v1');
    expect(
      resourceSubtitle(
        makeResource({
          id: 82,
          kind: 'ai_model',
          ai: ai({ baseUrl: 'https://user:pw@api.example.com/v1?key=secret' }),
        }),
      ),
    ).toBe('api.example.com/v1');
    expect(
      resourceSubtitle(makeResource({ id: 83, kind: 'ai_model', ai: ai({ baseUrl: '  ' }) })),
    ).toBe('未填写接口地址');
  });

  it('非 AI 资源仍显示来源与子类型', () => {
    expect(resourceSubtitle(makeResource({ id: 84, kind: 'raw', sourceUrl: '' }))).toBe(
      '自定义 · RAW',
    );
  });
});

describe('resourceFacts 规则事实', () => {
  it('代理规则：条目/格式/大小，格式按 resource.format 大写', () => {
    const text = makeResource({
      id: 30,
      kind: 'rules',
      ruleType: 'proxy',
      format: 'text',
      stats: { entries: 12, bytes: 2048 },
    });
    expect(resourceFacts(text)).toEqual([
      { label: '条目', value: '12' },
      { label: '格式', value: 'TEXT' },
      { label: '大小', value: '2.0 KB' },
    ]);
    const yaml = makeResource({
      id: 31,
      kind: 'rules',
      ruleType: 'proxy',
      format: 'yaml',
      stats: { entries: 3, bytes: 512 },
    });
    expect(resourceFacts(yaml).map((fact) => fact.value)).toEqual(['3', 'YAML', '512 B']);
  });

  it('净化/目录规则：规则/重复（0 也显示）/大小', () => {
    for (const ruleType of ['replace', 'toc'] as const) {
      expect(
        resourceFacts(
          makeResource({
            id: 32,
            kind: 'rules',
            ruleType,
            stats: { rules: 2, duplicates: 0, bytes: 512 },
          }),
        ),
      ).toEqual([
        { label: '规则', value: '2' },
        { label: '重复', value: '0' },
        { label: '大小', value: '512 B' },
      ]);
    }
  });
});

describe('resourceFacts TVBox/书源/OPML/通用事实', () => {
  it('TVBox：站点/直播（0 也显示）/大小；多仓：多仓/资源/大小', () => {
    expect(
      resourceFacts(
        makeResource({ id: 33, kind: 'tvbox_json', stats: { sites: 4, lives: 0, bytes: 100 } }),
      ),
    ).toEqual([
      { label: '站点', value: '4' },
      { label: '直播', value: '0' },
      { label: '大小', value: '100 B' },
    ]);
    expect(
      resourceFacts(
        makeResource({
          id: 34,
          kind: 'tvbox_json',
          stats: { multiRepo: true, urls: 3, entries: 3, bytes: 100 },
        }),
      ),
    ).toEqual([
      { label: '多仓', value: '3' },
      { label: '资源', value: '3' },
      { label: '大小', value: '100 B' },
    ]);
  });

  it('书源/OPML/通用：重复与分类为 0 时也显示，通用格式为 TEXT', () => {
    expect(
      resourceFacts(
        makeResource({
          id: 35,
          kind: 'legado_book_source',
          stats: { bookSources: 8, duplicates: 0, bytes: 4096 },
        }),
      ),
    ).toEqual([
      { label: '书源', value: '8' },
      { label: '重复', value: '0' },
      { label: '大小', value: '4.0 KB' },
    ]);
    expect(
      resourceFacts(
        makeResource({ id: 36, kind: 'opml', stats: { feeds: 5, categories: 0, bytes: 2048 } }),
      ),
    ).toEqual([
      { label: '订阅', value: '5' },
      { label: '分类', value: '0' },
      { label: '大小', value: '2.0 KB' },
    ]);
    expect(
      resourceFacts(makeResource({ id: 37, kind: 'raw', format: 'text', stats: { entries: 7 } })),
    ).toEqual([
      { label: '行', value: '7' },
      { label: '格式', value: 'TEXT' },
    ]);
  });
});

describe('resourceFacts AI 模型事实', () => {
  it('AI 模型保持 模型/对外名/端点，且每卡最多 3 项', () => {
    const facts = resourceFacts(
      makeResource({
        id: 38,
        kind: 'ai_model',
        ai: ai({
          models: models([
            { model: 'chat-a', mappings: ['a', 'b'] },
            { model: 'emb', mappings: ['e'], type: 'embedding' },
          ]),
        }),
      }),
    );
    expect(facts).toEqual([
      { label: '模型', value: '2' },
      { label: '对外名', value: '3' },
      { label: '端点', value: '2' },
    ]);
    expect(facts.length).toBeLessThanOrEqual(3);
  });
});

describe('source summary', () => {
  const resource = makeResource({ id: 8, kind: 'tvbox_json' });

  it('summarizes source state', () => {
    expect(sourceSummary(resource)).toBe('');
    expect(sourceSummary({ ...resource, sourceUrl: 'https://a.test' })).toBe('第三方来源');
    expect(
      sourceSummary({ ...resource, sourceUrl: 'https://a.test', sourceAutoUpdate: true }),
    ).toBe('自动更新');
    expect(
      sourceSummary({ ...resource, sourceUrl: 'https://a.test', sourceError: 'timeout' }),
    ).toBe('来源更新失败');
  });
});
