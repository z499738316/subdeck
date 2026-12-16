import { describe, expect, it } from 'vitest';
import type { ResourceListResponse } from '@/lib/contracts/generated';
import {
  buildAiEnabledCounts,
  buildAiTypeCounts,
  buildFilterCounts,
  type ResourceListStats,
} from './resource-counts';

type Stats = NonNullable<ResourceListResponse['meta']>['stats'];

function group(total: number, enabled: number, disabled: number, thirdParty: number) {
  return { total, enabled, disabled, thirdParty };
}

function statsOf(partial: Partial<Stats> = {}): ResourceListStats {
  return {
    total: 3,
    enabled: 2,
    disabled: 1,
    thirdParty: 1,
    kinds: { rules: 1, tvbox_json: 0, legado_book_source: 0, opml: 0, raw: 1, ai_model: 1 },
    ruleTypes: { proxy: 1, replace: 0, toc: 0 },
    byKind: {
      rules: group(1, 1, 0, 0),
      tvbox_json: group(0, 0, 0, 0),
      legado_book_source: group(0, 0, 0, 0),
      opml: group(0, 0, 0, 0),
      raw: group(1, 0, 1, 1),
      ai_model: group(1, 1, 0, 0),
    },
    byRuleType: {
      proxy: group(1, 1, 0, 0),
      replace: group(0, 0, 0, 0),
      toc: group(0, 0, 0, 0),
    },
    aiTypes: {
      chat: 0,
      embedding: 1,
      rerank: 0,
      tts: 0,
      asr: 0,
      image: 0,
      video: 0,
      moderation: 0,
    },
    aiEnabled: { all: 1, on: 1, off: 0 },
    aiModels: 1,
    aiEndpoints: 1,
    ...partial,
  };
}

describe('buildFilterCounts', () => {
  it('counts resource kinds from server stats; all = resource total only', () => {
    const counts = buildFilterCounts({
      stats: statsOf(),
      subscriptionTotal: 5,
      mcpTotal: 3,
    });
    expect(counts).toMatchObject({
      all: 3,
      rules: 1,
      ai_model: 1,
      raw: 1,
      subscriptions: 5,
      mcp: 3,
      tvbox_json: 0,
    });
  });

  it('shows dashes for missing resource stats without blocking subscription/MCP counts', () => {
    const counts = buildFilterCounts({
      stats: null,
      subscriptionTotal: 5,
      mcpTotal: 3,
    });
    expect(counts.all).toBe('—');
    expect(counts.rules).toBe('—');
    expect(counts.subscriptions).toBe(5);
    expect(counts.mcp).toBe(3);
  });

  it('shows a dash for subscription/MCP when unavailable, independent of resource counts', () => {
    const counts = buildFilterCounts({
      stats: statsOf(),
      subscriptionTotal: null,
      mcpTotal: null,
    });
    expect(counts.all).toBe(3);
    expect(counts.subscriptions).toBe('—');
    expect(counts.mcp).toBe('—');
    expect(counts.rules).toBe(1);
  });

  it('shows dashes for missing stats fields', () => {
    const counts = buildFilterCounts({
      stats: statsOf({ total: undefined as unknown as number, kinds: undefined as never }),
      subscriptionTotal: 1,
      mcpTotal: 1,
    });
    expect(counts.all).toBe('—');
    expect(counts.rules).toBe('—');
    expect(counts.subscriptions).toBe(1);
  });
});

describe('buildAiTypeCounts', () => {
  it('reads aiTypes/aiEnabled from server stats', () => {
    const counts = buildAiTypeCounts(statsOf());
    expect(counts.all).toBe(1);
    expect(counts.chat).toBe(0);
    expect(counts.embedding).toBe(1);
    expect(counts.tts).toBe(0);
  });

  it('replaces every count with a dash when stats are unavailable', () => {
    expect(buildAiTypeCounts(null)).toEqual({
      all: '—',
      chat: '—',
      embedding: '—',
      rerank: '—',
      tts: '—',
      asr: '—',
      image: '—',
      video: '—',
      moderation: '—',
    });
  });
});

describe('buildAiEnabledCounts', () => {
  it('reads aiEnabled from server stats', () => {
    expect(buildAiEnabledCounts(statsOf())).toEqual({ all: 1, on: 1, off: 0 });
    expect(buildAiEnabledCounts(null)).toEqual({ all: '—', on: '—', off: '—' });
  });
});
