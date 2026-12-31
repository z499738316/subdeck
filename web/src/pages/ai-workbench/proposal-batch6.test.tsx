import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { ProposalCard, ProposalContent } from './proposal-card';
import { ProposalActions } from './proposal-actions';
import { ProposalConfirmDialog } from './proposal-confirm-dialog';
import type { ProposalView } from './workbench-model';
import type { useProposalActions } from './use-proposal-actions';

const actions = {
  pendingId: null,
  submit: vi.fn(),
  refetch: vi.fn(),
} as unknown as ReturnType<typeof useProposalActions>;

function proposal(overrides: Partial<ProposalView> = {}): ProposalView {
  return {
    id: 11,
    number: 'PB-000011',
    toolName: 'merge_tvbox_sites',
    kind: 'merge',
    targetType: 'resource',
    targetId: '2',
    title: '合并站点到「家庭源」',
    summary: '合并到「家庭源」：新增站点 9 个、直播源 1 个；跳过重复站点 1 个、直播源 1 个',
    risk: 'write',
    elevated: true,
    status: 'awaiting_approval',
    statusLabel: '待审批',
    proposalRevision: 1,
    requiresConfirm: true,
    snapshotReserved: false,
    ...overrides,
  } as ProposalView;
}

function mergeDiff(count = 9) {
  return {
    before: { sites: 3, lives: 1 },
    after: { sites: 3 + count, lives: 2 },
    addedSites: Array.from({ length: count }, (_, index) => ({
      alias: `alias_${index}`,
      name: `站点${index}`,
      siteType: 3,
      api: `https://s${index}.example.test/api`,
      extChars: 860,
      extPreview: '{"a":"b"}',
    })),
    addedLives: [{ name: '央视源', link: 'https://live.example.test/a.m3u' }],
    skippedSites: 1,
    skippedLives: 1,
    skippedItems: [
      { kind: 'site', name: '重复站', reason: '与现有重复' },
      { kind: 'live', name: '重复源', reason: '与本次重复' },
    ],
  };
}

function removeProposal(): ProposalView {
  return proposal({
    id: 12,
    number: 'PB-000012',
    toolName: 'remove_tvbox_sites',
    kind: 'batch',
    risk: 'delete',
    elevated: false,
    requiresConfirm: true,
    title: '删除「家庭源」的 2 个站点',
    summary:
      '从「家庭源」删除站点 2 个（原 10 个，剩余 8 个）；本次只按站点名称匹配；若存在重名站点，会同时删除，请核对清单',
    diff: {
      before: { sites: 10 },
      after: { sites: 8 },
      removedSites: [
        {
          alias: 'alias_a',
          name: '采集',
          siteType: 1,
          api: 'https://x.example.test/api?token=****',
        },
        { alias: 'alias_b', name: '采集', siteType: 1, api: 'https://y.example.test/api' },
      ],
      nameOnly: true,
      duplicateNames: [
        { name: '采集', count: 2, alias: 'alias_a' },
        { name: '采集', count: 2, alias: 'alias_b' },
      ],
    } as unknown as ProposalView['diff'],
  });
}

describe('TVBox 提案内容区', () => {
  it('合并：计数行、逐站点块、纯文本地址、扩展预览与字数、跳过项、8/+20 分批', async () => {
    const user = userEvent.setup();
    const p = proposal({ diff: mergeDiff(9) as unknown as ProposalView['diff'] });
    renderWithProviders(
      <ProposalCard proposal={p}>
        <ProposalContent proposal={p} />
      </ProposalCard>,
    );
    expect(screen.getByTestId('proposal-tvbox-counts')).toHaveTextContent(
      '站点 3 → 12 · 直播源 1 → 2',
    );
    expect(screen.getByText('新增站点 9')).toBeInTheDocument();
    expect(screen.getByText('新增直播源 1')).toBeInTheDocument();
    expect(screen.getByText('跳过重复站点 1 · 跳过重复直播源 1')).toBeInTheDocument();
    expect(screen.getAllByTestId('proposal-tvbox-item')).toHaveLength(8);
    expect(screen.getByText('站点标识 alias_0 · 站点类型 3')).toBeInTheDocument();
    expect(screen.getByText('接口地址 https://s0.example.test/api')).toBeInTheDocument();
    expect(screen.getAllByText('扩展预览 {"a":"b"} · 扩展 860 字').length).toBeGreaterThan(0);
    expect(screen.queryByRole('link')).toBeNull();
    expect(p.diff).not.toContain('$step');
    const more = screen.getByTestId('proposal-tvbox-more');
    expect(more).toHaveTextContent('显示其余 4 行');
    await user.click(more);
    expect(screen.getAllByTestId('proposal-tvbox-item')).toHaveLength(12);
    expect(screen.queryByTestId('proposal-tvbox-more')).toBeNull();
  });

  it('删除：计数、仅按名称警告、重名逐行、删除清单、脱敏地址原样；无不可恢复徽标', () => {
    const p = removeProposal();
    renderWithProviders(
      <ProposalCard proposal={p}>
        <ProposalContent proposal={p} />
      </ProposalCard>,
    );
    expect(screen.getByTestId('proposal-tvbox-counts')).toHaveTextContent('站点 10 → 8');
    expect(screen.getByTestId('proposal-tvbox-warn')).toHaveTextContent(
      '只按名称匹配，重名站点会同时删除',
    );
    expect(screen.getByText('重名站点（2 行）')).toBeInTheDocument();
    expect(screen.getAllByText('采集 · 站点标识 alias_a').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('将删除 2 个站点')).toBeInTheDocument();
    expect(screen.getByText('接口地址 https://x.example.test/api?token=****')).toBeInTheDocument();
    expect(screen.queryByTestId('proposal-irrecoverable')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    // 其它 delete 类仍显示不可恢复
    const other = proposal({
      id: 13,
      kind: 'delete',
      risk: 'delete',
      elevated: false,
      targetType: 'aggregate',
      toolName: 'delete_aggregate',
      title: '删除聚合「X」',
    });
    renderWithProviders(<ProposalCard proposal={other}>{null}</ProposalCard>);
    expect(screen.getByTestId('proposal-irrecoverable')).toHaveTextContent('不可恢复');
  });
});

describe('TVBox 二次确认弹窗', () => {
  it('合并：标题、summary 不截断、条件式恢复句逐字、完整清单不折叠、无无条件可回滚', () => {
    const p = proposal({ diff: mergeDiff(9) as unknown as ProposalView['diff'] });
    const confirmRef = { current: { id: p.id, revision: p.proposalRevision } };
    renderWithProviders(
      <ProposalConfirmDialog
        open
        onOpenChange={vi.fn()}
        proposal={p}
        primaryLabel="批准并执行"
        style="elevated-outline"
        confirmRef={confirmRef}
        onConfirm={vi.fn()}
      />,
    );
    const dialog = screen.getByTestId('proposal-confirm-dialog');
    expect(
      within(dialog).getByRole('heading', { name: '批准并执行「家庭源」？' }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(p.summary)).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        '执行成功后记录资源版本；若版本记录成功，可在资源页版本历史或对话中回滚；版本保留受资源版本策略限制',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('取消')).toBeInTheDocument();
    const list = within(dialog).getByRole('list', { name: '将合并的站点' });
    expect(list).toHaveAttribute('tabindex', '0');
    // 9 站点 + 1 直播源完整列出，不折叠（无「显示其余」/ ProposalFoldText 开关）
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(within(list).queryByTestId('proposal-tvbox-more')).toBeNull();
    expect(within(list).queryByTestId('proposal-fold-toggle')).toBeNull();
    expect(dialog.textContent).not.toContain('可回滚');
  });
});

describe('TVBox 二次确认弹窗：删除', () => {
  it('删除：标题、恢复句、nameOnly 警告、重名清单、完整清单与按钮', () => {
    const p = removeProposal();
    const confirmRef = { current: { id: p.id, revision: p.proposalRevision } };
    renderWithProviders(
      <ProposalConfirmDialog
        open
        onOpenChange={vi.fn()}
        proposal={p}
        primaryLabel="确认删除"
        style="danger-solid"
        confirmRef={confirmRef}
        onConfirm={vi.fn()}
      />,
    );
    const dialog = screen.getByTestId('proposal-confirm-dialog');
    expect(
      within(dialog).getByRole('heading', { name: '确认删除「家庭源」中的 2 个站点？' }),
    ).toBeInTheDocument();
    expect(within(dialog).getByTestId('proposal-tvbox-confirm-warn')).toHaveTextContent(
      '只按名称匹配，重名站点会同时删除',
    );
    expect(within(dialog).getByTestId('proposal-tvbox-duplicates')).toHaveTextContent(
      '采集 · 站点标识 alias_a',
    );
    expect(within(dialog).getByRole('list', { name: '将删除的站点' })).toBeInTheDocument();
    expect(within(dialog).getByTestId('proposal-confirm-accept')).toHaveTextContent('确认删除');
    expect(dialog.textContent).not.toContain('可回滚');
  });
});

describe('采用草稿提案卡与查看草稿', () => {
  it('计数行、原正文（经脱敏）折叠文本、提示行；待审批显示「查看草稿」并传初始草稿页签', async () => {
    const user = userEvent.setup();
    const p = proposal({
      id: 21,
      number: 'PB-000021',
      toolName: 'adopt_output_draft',
      kind: 'update',
      targetType: 'output',
      targetId: '5',
      title: '采用草稿为正文「复盘」',
      summary: '用取证草稿替换复盘正文',
      risk: 'write',
      elevated: true,
      requiresConfirm: true,
      diff: {
        before: { chars: 4120, hash: 'a'.repeat(16), markdown: '旧正文'.repeat(300) },
        after: { chars: 3200, hash: 'b'.repeat(16), source: 'draft' },
      } as unknown as ProposalView['diff'],
    });
    const onOpenResult = vi.fn();
    renderWithProviders(
      <ProposalCard proposal={p}>
        <ProposalContent proposal={p} />
        <ProposalActions
          proposal={p}
          actions={actions}
          onPrefill={vi.fn()}
          onOpenResult={onOpenResult}
        />
      </ProposalCard>,
    );
    expect(screen.getByTestId('proposal-adopt-counts')).toHaveTextContent(
      '原正文 4120 字 → 草稿 3200 字',
    );
    expect(screen.getByText('原正文（经脱敏）')).toBeInTheDocument();
    expect(screen.getByTestId('proposal-adopt-note')).toHaveTextContent(
      '草稿内容请在产出详情的「取证草稿」查看',
    );
    expect(screen.queryByText('旧正文'.repeat(300))).toBeNull();
    expect(screen.getByTestId('proposal-fold-toggle')).toBeInTheDocument();
    expect(screen.getByText('草稿内容请在产出详情的「取证草稿」查看').textContent).not.toContain(
      'b'.repeat(16),
    );
    const draft = screen.getByRole('button', { name: '查看草稿' });
    await user.click(draft);
    expect(onOpenResult).toHaveBeenCalledWith('output', 5, 'draft');
  });
});
