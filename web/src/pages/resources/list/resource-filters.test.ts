import { describe, expect, it } from 'vitest';
import type { ResourceSummary } from '@/lib/contracts/generated';
import type { ResourceKind } from '@/lib/types';
import {
  aiTypeCounts,
  applyFilters,
  countResources,
  filterFromPath,
  isNarrowedFilterState,
  listQueryOf,
  mainFilterOf,
  matchesFilter,
  searchResources,
  type AiEnabledFilter,
  type AiTypeFilter,
  type FilterKey,
} from './resource-filters';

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
  };
}

const resources = [
  makeResource({ id: 1, kind: 'rules', ruleType: 'proxy', name: '主代理规则' }),
  makeResource({ id: 2, kind: 'rules', ruleType: 'replace', name: '净化规则' }),
  makeResource({ id: 3, kind: 'rules', ruleType: 'toc' }),
  makeResource({ id: 4, kind: 'tvbox_json' }),
  makeResource({ id: 5, kind: 'legado_book_source' }),
  makeResource({ id: 6, kind: 'opml' }),
  makeResource({
    id: 7,
    kind: 'ai_model',
    ai: { modelType: 'chat', model: 'm1' },
  }),
  makeResource({
    id: 8,
    kind: 'ai_model',
    ai: { modelType: 'embedding', model: 'm2' },
  }),
  makeResource({ id: 9, kind: 'raw', description: '配置文件' }),
];

describe('filterFromPath', () => {
  it('maps all resource routes', () => {
    expect(filterFromPath('/')).toBe('all');
    expect(filterFromPath('/rules')).toBe('rules');
    expect(filterFromPath('/rules/proxy')).toBe('rules:proxy');
    expect(filterFromPath('/rules/replace')).toBe('rules:replace');
    expect(filterFromPath('/rules/toc')).toBe('rules:toc');
    expect(filterFromPath('/tvbox')).toBe('tvbox_json');
    expect(filterFromPath('/booksources')).toBe('legado_book_source');
    expect(filterFromPath('/opml')).toBe('opml');
    expect(filterFromPath('/ai-models')).toBe('ai_model');
    expect(filterFromPath('/subscriptions')).toBe('subscriptions');
    expect(filterFromPath('/generic')).toBe('raw');
    expect(filterFromPath('/mcp')).toBe('mcp');
  });

  it('maps route filters to server list query params', () => {
    expect(listQueryOf('all')).toEqual({});
    expect(listQueryOf('subscriptions')).toEqual({});
    expect(listQueryOf('mcp')).toEqual({});
    expect(listQueryOf('rules')).toEqual({ kind: 'rules' });
    expect(listQueryOf('rules:proxy')).toEqual({ kind: 'rules', ruleType: 'proxy' });
    expect(listQueryOf('rules:replace')).toEqual({ kind: 'rules', ruleType: 'replace' });
    expect(listQueryOf('rules:toc')).toEqual({ kind: 'rules', ruleType: 'toc' });
    expect(listQueryOf('tvbox_json')).toEqual({ kind: 'tvbox_json' });
    expect(listQueryOf('legado_book_source')).toEqual({ kind: 'legado_book_source' });
    expect(listQueryOf('opml')).toEqual({ kind: 'opml' });
    expect(listQueryOf('ai_model')).toEqual({ kind: 'ai_model' });
    expect(listQueryOf('raw')).toEqual({ kind: 'raw' });
  });

  it('falls back to all for unknown paths and trailing slashes', () => {
    expect(filterFromPath('/unknown')).toBe('all');
    expect(filterFromPath('/rules/')).toBe('rules');
  });
});

describe('filters and counts', () => {
  it('groups rule subtypes under the rules main filter', () => {
    expect(mainFilterOf('rules:proxy')).toBe('rules');
    expect(mainFilterOf('rules:toc')).toBe('rules');
    expect(mainFilterOf('ai_model')).toBe('ai_model');
  });

  it('matches kinds and rule subtypes', () => {
    expect(resources.filter((item) => matchesFilter(item, 'rules'))).toHaveLength(3);
    expect(resources.filter((item) => matchesFilter(item, 'rules:replace'))).toHaveLength(1);
    expect(resources.filter((item) => matchesFilter(item, 'all'))).toHaveLength(9);
  });

  it('counts resources per filter', () => {
    expect(countResources(resources, 'all')).toBe(9);
    expect(countResources(resources, 'rules')).toBe(3);
    expect(countResources(resources, 'rules:proxy')).toBe(1);
    expect(countResources(resources, 'ai_model')).toBe(2);
    expect(countResources(resources, 'raw')).toBe(1);
  });

  it('counts AI model subtypes', () => {
    const counts = aiTypeCounts(resources);
    expect(counts.all).toBe(2);
    expect(counts.chat).toBe(1);
    expect(counts.embedding).toBe(1);
    expect(counts.tts).toBe(0);
  });
});

describe('search and combined filtering', () => {
  it('searches name, slug and description case-insensitively', () => {
    expect(searchResources(resources, '主代理')).toHaveLength(1);
    expect(searchResources(resources, 'r-9')).toHaveLength(1);
    expect(searchResources(resources, '配置文件')).toHaveLength(1);
    expect(searchResources(resources, '   ')).toHaveLength(9);
  });

  it('combines route filter, search and AI type', () => {
    const result = applyFilters(resources, {
      filter: 'ai_model',
      query: '',
      aiType: 'embedding',
    });
    expect(result.map((item) => item.id)).toEqual([8]);
    expect(
      applyFilters(resources, { filter: 'rules:proxy', query: '', aiType: 'all' }),
    ).toHaveLength(1);
    expect(applyFilters(resources, { filter: 'ai_model', query: '', aiType: 'tts' })).toHaveLength(
      0,
    );
  });
});

describe('isNarrowedFilterState（裁决二：缩窄态判定）', () => {
  const base = {
    query: '',
    filter: 'all' as FilterKey,
    aiType: 'all' as AiTypeFilter,
    aiEnabled: 'all' as AiEnabledFilter,
  };

  it('is false when only a main tab is selected', () => {
    expect(isNarrowedFilterState(base)).toBe(false);
    expect(isNarrowedFilterState({ ...base, filter: 'rules' })).toBe(false);
    expect(isNarrowedFilterState({ ...base, filter: 'ai_model' })).toBe(false);
    expect(isNarrowedFilterState({ ...base, filter: 'subscriptions' })).toBe(false);
    expect(isNarrowedFilterState({ ...base, filter: 'mcp' })).toBe(false);
  });

  it('is true when the search keyword is non-blank (trim)', () => {
    expect(isNarrowedFilterState({ ...base, query: '规则' })).toBe(true);
    expect(isNarrowedFilterState({ ...base, query: '   ' })).toBe(false);
  });

  it('is true when a rule sub-type filter is active', () => {
    for (const filter of ['rules:proxy', 'rules:replace', 'rules:toc'] as FilterKey[]) {
      expect(isNarrowedFilterState({ ...base, filter })).toBe(true);
    }
  });

  it('is true when an AI type or enabled filter is active', () => {
    expect(isNarrowedFilterState({ ...base, aiType: 'chat' })).toBe(true);
    expect(isNarrowedFilterState({ ...base, aiEnabled: 'on' })).toBe(true);
    expect(isNarrowedFilterState({ ...base, aiEnabled: 'off' })).toBe(true);
  });
});
