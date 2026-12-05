import { describe, expect, it } from 'vitest';
import type { ResourceSummary } from '@/lib/contracts/generated';
import type { ResourceKind } from '@/lib/types';
import { aiCountDisplays, buildFilterCounts } from './resource-counts';

function resource(
  id: number,
  kind: ResourceKind,
  extra: Partial<ResourceSummary> = {},
): ResourceSummary {
  return {
    id,
    kind,
    slug: `r-${id}`,
    name: `资源 ${id}`,
    description: '',
    ruleType: kind === 'rules' ? 'proxy' : '',
    ai: null,
    revision: 1,
    ...extra,
  };
}

const resources = [
  resource(1, 'rules'),
  resource(2, 'ai_model', {
    ai: { modelType: 'embedding' },
  }),
  resource(3, 'raw'),
];

describe('buildFilterCounts', () => {
  it('counts resources, subscriptions and MCP; all includes MCP', () => {
    const counts = buildFilterCounts({
      resources,
      resourceFailed: false,
      subscriptionTotal: 5,
      mcpTotal: 3,
    });
    expect(counts).toMatchObject({
      all: 11,
      rules: 1,
      ai_model: 1,
      raw: 1,
      subscriptions: 5,
      mcp: 3,
      tvbox_json: 0,
    });
  });

  it('shows dashes for failed sections without blocking others', () => {
    const counts = buildFilterCounts({
      resources,
      resourceFailed: true,
      subscriptionTotal: 5,
      mcpTotal: 3,
    });
    expect(counts.all).toBe('—');
    expect(counts.rules).toBe('—');
    expect(counts.subscriptions).toBe(5);
    expect(counts.mcp).toBe(3);
  });

  it('shows a dash for all when any segment (subscriptions or MCP) is unavailable', () => {
    const counts = buildFilterCounts({
      resources,
      resourceFailed: false,
      subscriptionTotal: null,
      mcpTotal: null,
    });
    expect(counts.all).toBe('—');
    expect(counts.subscriptions).toBe('—');
    expect(counts.mcp).toBe('—');
    expect(counts.rules).toBe(1);
  });

  it('does not block rules counts when only MCP is unavailable', () => {
    const counts = buildFilterCounts({
      resources,
      resourceFailed: false,
      subscriptionTotal: 5,
      mcpTotal: null,
    });
    expect(counts.all).toBe('—');
    expect(counts.mcp).toBe('—');
    expect(counts.rules).toBe(1);
    expect(counts.subscriptions).toBe(5);
  });
});

describe('aiCountDisplays', () => {
  it('returns counts unchanged when resources loaded', () => {
    const counts = { all: 2, chat: 1, embedding: 1 };
    expect(aiCountDisplays(counts, false)).toBe(counts);
  });

  it('replaces every count with a dash when resources failed', () => {
    expect(aiCountDisplays({ all: 2, chat: 1, embedding: 1 }, true)).toEqual({
      all: '—',
      chat: '—',
      embedding: '—',
    });
  });
});
