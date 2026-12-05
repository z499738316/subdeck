import { describe, expect, it } from 'vitest';
import type { ResourceSummary } from '@/lib/contracts/generated';
import type { ResourceKind } from '@/lib/types';
import { resourceListStats, type ResourceSourceState } from './resource-list-stats';

/*
 * 2026-11-29 返工：统计卡等高只改展示层（.sd-stat-tile min-height），
 * 不得改计数口径、图标语义、`—` 占位或 加载中/资源不可用 hint。
 */

function makeResource(
  partial: Partial<ResourceSummary> & { id: number; kind: ResourceKind },
): ResourceSummary {
  return {
    slug: `stat-${partial.id}`,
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

const items = [
  makeResource({ id: 1, kind: 'tvbox_json', enabled: true, sourceUrl: 'https://example.test/a' }),
  makeResource({ id: 2, kind: 'tvbox_json', enabled: false }),
];

describe('resourceListStats 展示语义（等高返工不改数据）', () => {
  it('ready：计数口径/图标/tone 保持原样，「全部」有图标、按类型无图标且无 hint', () => {
    const all = resourceListStats(items, 'all', 'ready');
    expect(all.map((item) => item.label)).toEqual(['资源总数', '启用', '停用', '类型']);
    expect(all.map((item) => item.value)).toEqual([2, 1, 1, 1]);
    expect(all.every((item) => Boolean(item.icon))).toBe(true);
    expect(all.every((item) => item.hint === undefined)).toBe(true);

    const tvbox = resourceListStats(items, 'tvbox_json', 'ready');
    expect(tvbox.map((item) => item.label)).toEqual(['TVBox', '启用', '停用', '第三方来源']);
    expect(tvbox.map((item) => item.value)).toEqual([2, 1, 1, 1]);
    expect(tvbox.every((item) => item.icon === undefined)).toBe(true);
    expect(tvbox.every((item) => item.hint === undefined)).toBe(true);
    expect(tvbox.map((item) => item.tone)).toEqual([undefined, 'success', undefined, 'info']);
  });

  it('loading/error：保留 — 占位与 hint，不伪造 0、不隐藏不可用提示', () => {
    for (const state of ['loading', 'error'] as ResourceSourceState[]) {
      const hint = state === 'loading' ? '加载中' : '资源不可用';
      const stats = resourceListStats(items, 'rules', state);
      expect(stats.map((item) => item.value)).toEqual(['—', '—', '—', '—']);
      expect(stats.map((item) => item.hint)).toEqual([hint, hint, hint, hint]);
    }
  });
});
