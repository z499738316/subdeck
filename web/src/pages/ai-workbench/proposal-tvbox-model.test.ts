import { describe, expect, it } from 'vitest';
import {
  TVBOX_RECOVERY_SENTENCE,
  isTvboxMerge,
  isTvboxSitesRemove,
  tvboxBlocks,
  tvboxMergeCountsText,
  tvboxRemoveCountsText,
  tvboxViewOf,
} from './proposal-tvbox-model';
import { adoptDraftViewOf, isAdoptDraft } from './proposal-adopt-model';
import { isIrrecoverable } from './workbench-model';
import type { ProposalView as PV } from './workbench-model';

function proposal(overrides: Partial<PV> = {}): PV {
  return {
    id: 1,
    number: 'PB-000001',
    toolName: 'merge_tvbox_sites',
    kind: 'merge',
    targetType: 'resource',
    targetId: '2',
    title: '合并站点到「家庭源」',
    summary: '摘要',
    risk: 'write',
    elevated: true,
    status: 'awaiting_approval',
    statusLabel: '待审批',
    proposalRevision: 1,
    requiresConfirm: true,
    snapshotReserved: false,
    ...overrides,
  } as PV;
}

const mergeDiff = {
  before: { sites: 3, lives: 1 },
  after: { sites: 6, lives: 2 },
  addedSites: [
    {
      alias: 'csp_XYQ',
      name: '星星影视',
      siteType: 3,
      api: 'https://x.example/api',
      extChars: 860,
      extPreview: '{"a":"b"}',
    },
  ],
  addedLives: [{ name: '央视源', link: 'https://x.example/live.m3u' }],
  skippedSites: 1,
  skippedLives: 1,
  skippedItems: [{ kind: 'site', name: '重复', reason: '与现有重复' }],
};

const removeDiff = {
  before: { sites: 10 },
  after: { sites: 8 },
  removedSites: [
    { alias: 'alias_a', name: '采集', siteType: 1, api: 'https://x.example/api?token=****' },
    { alias: 'alias_b', name: '采集', siteType: 1, api: 'https://y.example/api' },
  ],
  nameOnly: true,
  duplicateNames: [
    { name: '采集', count: 2, alias: 'alias_a' },
    { name: '采集', count: 2, alias: 'alias_b' },
  ],
};

describe('TVBox / adopt 结构判定', () => {
  it('合并与删除命中；普通 diff / 回滚 diff / adopt diff 不命中', () => {
    expect(isTvboxMerge({ diff: mergeDiff })).toBe(true);
    expect(isTvboxSitesRemove({ diff: removeDiff })).toBe(true);
    expect(isTvboxMerge({ diff: removeDiff })).toBe(false);
    expect(isTvboxSitesRemove({ diff: mergeDiff })).toBe(false);
    for (const diff of [
      { before: { a: 1 }, after: { a: 2 } },
      { rollback: { objectType: 'resource' } },
      { before: { chars: 1 }, after: { chars: 2, source: 'draft' } },
      null,
      'text',
    ]) {
      expect(tvboxViewOf({ diff })).toBeNull();
    }
    expect(isTvboxMerge({ diff: { addedSites: [], addedLives: [] } })).toBe(false);
  });

  it('adopt 结构判定：before.chars + after.chars + after.source=draft', () => {
    const diff = {
      before: { chars: 4120, hash: 'a'.repeat(16), markdown: '旧正文' },
      after: { chars: 3200, hash: 'b'.repeat(16), source: 'draft' },
    };
    expect(isAdoptDraft({ diff })).toBe(true);
    expect(adoptDraftViewOf({ diff })).toEqual({
      beforeChars: 4120,
      afterChars: 3200,
      beforeMarkdown: '旧正文',
    });
    expect(isAdoptDraft({ diff: mergeDiff })).toBe(false);
    expect(isAdoptDraft({ diff: { before: { chars: 1 }, after: { chars: 2 } } })).toBe(false);
    expect(
      isAdoptDraft({ diff: { before: { chars: 1 }, after: { chars: 2, source: 'draft' } } }),
    ).toBe(false);
  });
});

describe('TVBox 视图汇总与不可恢复标记', () => {
  it('视图汇总、块序列、重名逐行与条件式恢复句', () => {
    const merge = tvboxViewOf({ diff: mergeDiff });
    expect(merge?.type).toBe('merge');
    if (merge?.type === 'merge') {
      expect(tvboxMergeCountsText(merge)).toBe('站点 3 → 6 · 直播源 1 → 2');
      expect(merge.addedSites[0].extChars).toBe(860);
      expect(tvboxBlocks(merge)).toHaveLength(3);
    }
    const remove = tvboxViewOf({ diff: removeDiff });
    expect(remove?.type).toBe('remove');
    if (remove?.type === 'remove') {
      expect(tvboxRemoveCountsText(remove)).toBe('站点 10 → 8');
      expect(remove.duplicateNames.map((item) => item.alias)).toEqual(['alias_a', 'alias_b']);
      expect(tvboxBlocks(remove)).toHaveLength(4);
    }
    expect(TVBOX_RECOVERY_SENTENCE).toBe(
      '执行成功后记录资源版本；若版本记录成功，可在资源页版本历史或对话中回滚；版本保留受资源版本策略限制',
    );
    expect(TVBOX_RECOVERY_SENTENCE.includes('版本历史或对话中回滚')).toBe(true);
    expect(TVBOX_RECOVERY_SENTENCE.includes('可回滚')).toBe(false);
    expect(TVBOX_RECOVERY_SENTENCE.startsWith('执行成功后')).toBe(true);
  });

  it('不可恢复标记：batch ∧ resource 不显示，其它 delete 仍显示', () => {
    const remove = proposal({
      kind: 'batch',
      risk: 'delete',
      elevated: false,
      requiresConfirm: true,
      targetType: 'resource',
      toolName: 'remove_tvbox_sites',
    });
    expect(isIrrecoverable(remove)).toBe(false);
    expect(
      isIrrecoverable(proposal({ kind: 'delete', risk: 'delete', targetType: 'resource' })),
    ).toBe(true);
    expect(
      isIrrecoverable(proposal({ kind: 'delete', risk: 'delete', targetType: 'aggregate' })),
    ).toBe(true);
    expect(
      isIrrecoverable(proposal({ kind: 'batch', risk: 'delete', targetType: 'aggregate' })),
    ).toBe(true);
  });
});
