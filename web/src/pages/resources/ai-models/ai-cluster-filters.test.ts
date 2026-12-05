import { describe, expect, it } from 'vitest';
import type { ResourceSummary } from '@/lib/contracts/generated';
import type { ResourceAi } from '@/lib/contracts/generated';
import {
  aiClusterResources,
  aiEnabledCounts,
  clusterMatchesEnabled,
  clusterMatchesFilters,
  filterAiClusters,
  hasActiveAiFilters,
} from './ai-cluster-filters';

function ai(partial: Partial<ResourceAi> = {}): ResourceAi {
  return {
    protocol: 'openai',
    endpoints: [],
    baseUrl: 'https://api.example.com/v1',
    model: '',
    models: [],
    modelType: 'chat',
    capabilities: [],
    typeConfig: {},
    limits: {},
    auth: 'auto',
    allowPrivate: false,
    thinkingPolicy: 'auto',
    hasKey: true,
    budget: {
      enabled: false,
      dailyTokens: null,
      monthlyTokens: null,
      dailyCost: null,
      monthlyCost: null,
      softPercent: 80,
      hardAction: 'reject',
    },
    keyStrategy: 'rotate',
    pricing: {
      mode: 'usage',
      expression: '',
      input: 0,
      output: 0,
      cacheWrite: 0,
      cacheRead: 0,
      request: 0,
      multiplier: 1,
      configured: false,
    },
    ...partial,
  } as ResourceAi;
}

function resource(partial: Partial<ResourceSummary> = {}): ResourceSummary {
  return {
    id: 1,
    slug: 'demo',
    name: '演示集群',
    kind: 'ai_model',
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
    ai: ai(),
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    stats: {},
    ...partial,
  } as ResourceSummary;
}

const models = [
  {
    model: 'gpt-4o-2024',
    mappings: ['gpt-4o', 'gpt-4o-alias'],
    enabled: true,
    type: 'chat',
  },
  {
    model: 'text-embedding-3-large',
    mappings: ['embed-large'],
    enabled: false,
    type: 'embedding',
  },
];

const clusterA = resource({
  id: 11,
  slug: 'deepseek',
  name: 'DeepSeek 集群',
  ai: ai({ baseUrl: 'https://api.deepseek.com/v1', models }),
});

const clusterB = resource({
  id: 12,
  slug: 'backup',
  name: '备用集群',
  enabled: false,
  ai: ai({
    baseUrl: 'https://backup.example.com',
    models: [
      {
        model: 'glm-4.6-upstream',
        mappings: ['glm-4.6'],
        enabled: true,
        type: 'chat',
      },
    ],
  }),
});

const raw = resource({ id: 90, kind: 'raw', name: '普通资源', ai: null });

describe('aiClusterResources', () => {
  it('只保留 kind=ai_model 的资源', () => {
    expect(aiClusterResources([clusterA, raw, clusterB]).map((item) => item.id)).toEqual([11, 12]);
  });
});

describe('clusterMatchesEnabled / aiEnabledCounts', () => {
  it('按集群 enabled 过滤并计数', () => {
    expect(clusterMatchesEnabled(clusterA, 'all')).toBe(true);
    expect(clusterMatchesEnabled(clusterA, 'on')).toBe(true);
    expect(clusterMatchesEnabled(clusterA, 'off')).toBe(false);
    expect(clusterMatchesEnabled(clusterB, 'off')).toBe(true);
    expect(aiEnabledCounts([clusterA, raw, clusterB])).toEqual({ all: 2, on: 1, off: 1 });
  });
});

describe('filterAiClusters / clusterMatchesFilters', () => {
  const all = { type: 'all', enabled: 'all', query: '' } as const;

  it('类型按集群内模型类型（含停用行）过滤', () => {
    expect(
      filterAiClusters([clusterA, clusterB, raw], { ...all, type: 'embedding' }).map((r) => r.id),
    ).toEqual([11]);
    expect(filterAiClusters([clusterA, clusterB], { ...all, type: 'image' })).toEqual([]);
  });

  it('类型 + 集群启用 + 搜索 AND', () => {
    expect(
      filterAiClusters([clusterA, clusterB], {
        type: 'chat',
        enabled: 'on',
        query: 'deepseek',
      }).map((item) => item.id),
    ).toEqual([11]);
    expect(
      filterAiClusters([clusterA, clusterB], { type: 'chat', enabled: 'off', query: '' }).map(
        (item) => item.id,
      ),
    ).toEqual([12]);
  });

  it('搜索覆盖集群名/slug/描述/baseUrl/上游模型名/对外名', () => {
    expect(clusterMatchesFilters(clusterA, { ...all, query: 'DeepSeek 集群' })).toBe(true);
    expect(clusterMatchesFilters(clusterA, { ...all, query: 'DEEPSEEK' })).toBe(true);
    expect(clusterMatchesFilters(clusterA, { ...all, query: 'api.deepseek.com' })).toBe(true);
    expect(clusterMatchesFilters(clusterA, { ...all, query: 'embedding-3' })).toBe(true);
    expect(clusterMatchesFilters(clusterA, { ...all, query: 'gpt-4o-2024' })).toBe(true);
    expect(clusterMatchesFilters(clusterA, { ...all, query: 'gpt-4o-alias' })).toBe(true);
    expect(clusterMatchesFilters(clusterA, { ...all, query: 'missing' })).toBe(false);
  });

  it('描述命中也保留集群', () => {
    const withDescription = resource({ ...clusterA, id: 13, description: '内网专用网关' });
    expect(clusterMatchesFilters(withDescription, { ...all, query: '内网' })).toBe(true);
  });
});

describe('hasActiveAiFilters', () => {
  it('类型/状态/搜索任一非默认即视为有筛选', () => {
    expect(hasActiveAiFilters({ type: 'all', enabled: 'all', query: '' })).toBe(false);
    expect(hasActiveAiFilters({ type: 'all', enabled: 'all', query: '   ' })).toBe(false);
    expect(hasActiveAiFilters({ type: 'embedding', enabled: 'all', query: '' })).toBe(true);
    expect(hasActiveAiFilters({ type: 'all', enabled: 'off', query: '' })).toBe(true);
    expect(hasActiveAiFilters({ type: 'all', enabled: 'all', query: 'x' })).toBe(true);
  });
});
