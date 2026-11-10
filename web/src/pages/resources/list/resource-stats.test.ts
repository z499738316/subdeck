import { describe, expect, it } from 'vitest';
import type { Resource, ResourceAi, ResourceKind } from '@/lib/api-types';
import {
  aiDisplayPath,
  capabilityLabels,
  endpointShortList,
  formatResourceStats,
  kindCode,
  pricingLabel,
  protectedUrl,
  publicUrl,
  sourceSummary,
} from './resource-stats';

function makeResource(partial: Partial<Resource> & { id: number; kind: ResourceKind }): Resource {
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
    publicPath: '/raw/x.txt',
    stats: {},
    ...partial,
  };
}

function ai(partial: Partial<ResourceAi>): ResourceAi {
  return {
    protocol: 'anthropic',
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    baseUrl: 'https://api.example.com',
    model: 'claude-test',
    modelType: 'chat',
    capabilities: ['text', 'tool_call'],
    typeConfig: {},
    limits: {},
    auth: 'auto',
    allowPrivate: false,
    thinkingPolicy: 'auto',
    hasKey: true,
    budget: undefined as unknown as ResourceAi['budget'],
    keyStrategy: '',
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
    ).toBe('Anthropic · m1 · 未配置密钥');
  });
});

describe('AI helpers', () => {
  it('lists endpoint shorts and display path', () => {
    expect(endpointShortList(ai({}))).toBe('Anthropic');
    expect(
      endpointShortList(
        ai({
          endpoints: [
            { type: 'anthropic', path: '/v1/messages', method: 'POST' },
            { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
          ],
          protocol: 'openai',
        }),
      ),
    ).toBe('Anthropic / Chat');
    expect(aiDisplayPath(makeResource({ id: 6, kind: 'ai_model', ai: ai({}) }))).toBe(
      'https://api.example.com/v1/messages',
    );
  });

  it('maps capabilities and pricing', () => {
    const resource = makeResource({ id: 7, kind: 'ai_model', ai: ai({}) });
    expect(capabilityLabels(resource)).toEqual(['文本', '工具调用']);
    expect(pricingLabel(resource)).toBe('按量计费');
  });
});

describe('URLs and source summary', () => {
  const resource = makeResource({ id: 8, kind: 'tvbox_json', publicPath: '/tvbox/demo.json' });

  it('joins base URL and path', () => {
    expect(publicUrl(resource, 'https://deck.example.com/')).toBe(
      'https://deck.example.com/tvbox/demo.json',
    );
    expect(publicUrl(resource, 'https://deck.example.com')).toBe(
      'https://deck.example.com/tvbox/demo.json',
    );
  });

  it('appends encoded token only for protected links', () => {
    expect(protectedUrl(resource, 'https://x.test', null)).toBe('https://x.test/tvbox/demo.json');
    expect(protectedUrl(resource, 'https://x.test', 'a b')).toBe(
      'https://x.test/tvbox/demo.json?token=a%20b',
    );
  });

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
