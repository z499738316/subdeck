import { describe, expect, it } from 'vitest';
import type { ResourceListResponse } from '@/lib/contracts/generated';
import type { ResourceListStats } from './resource-counts';
import { resourceListStats, type ResourceSourceState } from './resource-list-stats';

/*
 * 统计卡计数改为服务端 meta.stats：不得由当页数组推导；
 * 缺失/加载/失败保持 `—` 与对应 hint。
 */

type Stats = NonNullable<ResourceListResponse['meta']>['stats'];

function statsOf(partial: Partial<Stats> = {}): ResourceListStats {
  return {
    total: 5,
    enabled: 3,
    disabled: 2,
    thirdParty: 1,
    kinds: { rules: 2, tvbox_json: 2, legado_book_source: 1, opml: 0, raw: 0, ai_model: 0 },
    ruleTypes: { proxy: 1, replace: 1, toc: 0 },
    aiTypes: {
      chat: 0,
      embedding: 0,
      rerank: 0,
      tts: 0,
      asr: 0,
      image: 0,
      video: 0,
      moderation: 0,
    },
    aiEnabled: { all: 0, on: 0, off: 0 },
    ...partial,
  };
}

describe('resourceListStats 服务端全量统计口径', () => {
  it('ready：「全部」取服务端总数/启用/停用与类型数', () => {
    const all = resourceListStats(statsOf(), 'all', 'ready');
    expect(all.map((item) => item.label)).toEqual(['资源总数', '启用', '停用', '类型']);
    expect(all.map((item) => item.value)).toEqual([5, 3, 2, 3]);
    expect(all.every((item) => Boolean(item.icon))).toBe(true);
    expect(all.every((item) => item.hint === undefined)).toBe(true);
  });

  it('ready：规则页取 ruleTypes 与规则总数', () => {
    const rules = resourceListStats(statsOf(), 'rules', 'ready');
    expect(rules.map((item) => item.label)).toEqual([
      '代理规则',
      '替换规则',
      'TOC 规则',
      '规则总数',
    ]);
    expect(rules.map((item) => item.value)).toEqual([1, 1, 0, 2]);
  });

  it('ready：类型页取 kinds 计数，细分维度缺失显示 — 与统计不可用', () => {
    const tvbox = resourceListStats(statsOf(), 'tvbox_json', 'ready');
    expect(tvbox.map((item) => item.label)).toEqual(['TVBox', '启用', '停用', '第三方来源']);
    expect(tvbox.map((item) => item.value)).toEqual([2, '—', '—', '—']);
    expect(tvbox.map((item) => item.hint)).toEqual([
      undefined,
      '统计不可用',
      '统计不可用',
      '统计不可用',
    ]);
    expect(tvbox.map((item) => item.tone)).toEqual([undefined, 'success', undefined, 'info']);
  });

  it('ready 但 stats 缺失：全部显示 — 与统计不可用', () => {
    const stats = resourceListStats(null, 'all', 'ready');
    expect(stats.map((item) => item.value)).toEqual(['—', '—', '—', '—']);
    expect(stats.map((item) => item.hint)).toEqual([
      '统计不可用',
      '统计不可用',
      '统计不可用',
      '统计不可用',
    ]);
  });

  it('loading/error：保留 — 占位与 hint，不伪造 0、不显示假计数', () => {
    for (const state of ['loading', 'error'] as ResourceSourceState[]) {
      const hint = state === 'loading' ? '加载中' : '资源不可用';
      const stats = resourceListStats(statsOf(), 'rules', state);
      expect(stats.map((item) => item.value)).toEqual(['—', '—', '—', '—']);
      expect(stats.map((item) => item.hint)).toEqual([hint, hint, hint, hint]);
    }
  });
});
