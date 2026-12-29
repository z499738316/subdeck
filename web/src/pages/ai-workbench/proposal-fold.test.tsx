/**
 * 提案内容区多行值折叠（Phase 3 批 3，02-ui §4.7 / AC-10-5 / U7）：
 * definition / delivery 二级展平（点号键）、多行或超 200 码点纯文本折叠块（200 码点 + … +
 * 展开全文 / 收起全文 + aria-expanded）、纯文本无 HTML、短单行不变、8 行上限不变、
 * create 类待审批卡片默认展开（run-view-parts 与 timeline-group 两处 S4）。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/utils';
import type { ProposalView } from './workbench-model';
import type { useProposalActions } from './use-proposal-actions';
import { ProposalContent } from './proposal-card';
import { ProposalsSection } from './run-view-parts';

function proposal(overrides: Partial<ProposalView> = {}): ProposalView {
  return {
    id: 1,
    number: 'PB-000001',
    toolName: 'create_output',
    kind: 'create',
    targetType: 'output',
    title: '新建 产出「周报」',
    summary: '说明',
    risk: 'write',
    elevated: false,
    status: 'awaiting_approval',
    statusLabel: '待审批',
    proposalRevision: 1,
    requiresConfirm: true,
    snapshotReserved: false,
    diff: null,
    payload: { body: {} },
    ...overrides,
  } as ProposalView;
}

const actions = {
  pendingId: null,
  submit: vi.fn().mockResolvedValue(undefined),
  refetch: vi.fn(),
} as unknown as ReturnType<typeof useProposalActions>;

describe('ProposalContent 二级展平与折叠文本块', () => {
  it('多行且超 200 码点：definition.markdown 默认前 200 码点 + …，展开全文 / 收起全文', () => {
    const markdown = `# 复盘\n\n${'内容'.repeat(120)}`;
    const chars = Array.from(markdown);
    expect(chars.length).toBeGreaterThan(200);
    renderWithProviders(
      <ProposalContent proposal={proposal({ payload: { body: { definition: { markdown } } } })} />,
    );
    expect(screen.getByText('definition.markdown:')).toBeInTheDocument();
    const fold = screen.getByTestId('proposal-fold-text');
    expect(fold.textContent).toBe(`${chars.slice(0, 200).join('')}…`);
    const toggle = screen.getByRole('button', { name: '展开全文' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle.getAttribute('aria-controls')).toBe(fold.id);
    fireEvent.click(toggle);
    expect(screen.getByTestId('proposal-fold-text').textContent).toBe(markdown);
    expect(screen.getByRole('button', { name: '收起全文' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: '收起全文' }));
    expect(screen.getByTestId('proposal-fold-text').textContent).toBe(
      `${chars.slice(0, 200).join('')}…`,
    );
    expect(screen.getByRole('button', { name: '展开全文' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('单行超 200 码点同样折叠', () => {
    const markdown = 'x'.repeat(205);
    renderWithProviders(
      <ProposalContent proposal={proposal({ payload: { body: { definition: { markdown } } } })} />,
    );
    expect(screen.getByTestId('proposal-fold-text').textContent).toBe(`${'x'.repeat(200)}…`);
    fireEvent.click(screen.getByRole('button', { name: '展开全文' }));
    expect(screen.getByTestId('proposal-fold-text').textContent).toBe(markdown);
  });
});

describe('ProposalContent 二级展平值展示', () => {
  it('delivery.channelIds 数组显示 [1,7]、delivery.deepLink 显示 true', () => {
    renderWithProviders(
      <ProposalContent
        proposal={proposal({
          payload: {
            body: {
              delivery: { channelIds: [1, 7], deepLink: true },
            },
          },
        })}
      />,
    );
    expect(screen.getByText('delivery.channelIds: [1,7]')).toBeInTheDocument();
    expect(screen.getByText('delivery.deepLink: true')).toBeInTheDocument();
  });

  it('纯文本无 HTML 节点：<script> 与 **x** 原样可见', () => {
    const markdown = '<script>alert(1)</script>\n**x**';
    const { container } = renderWithProviders(
      <ProposalContent proposal={proposal({ payload: { body: { definition: { markdown } } } })} />,
    );
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('strong')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
    expect(container.textContent).toContain('**x**');
  });

  it('短单行 ≤200 码点保持单行，无折叠控件', () => {
    renderWithProviders(
      <ProposalContent
        proposal={proposal({ payload: { body: { definition: { markdown: '短正文' } } } })}
      />,
    );
    expect(screen.getByText('definition.markdown: 短正文')).toBeInTheDocument();
    expect(screen.queryByTestId('proposal-fold-text')).toBeNull();
    expect(screen.queryByTestId('proposal-fold-toggle')).toBeNull();
  });
});

describe('ProposalContent 展开上限与其它对象截断', () => {
  it('其他嵌套对象仍按既有 JSON 截断，不二级展平', () => {
    const longValue = 'y'.repeat(300);
    renderWithProviders(
      <ProposalContent
        proposal={proposal({
          payload: {
            body: {
              other: { deep: longValue },
              definition: { markdown: '短' },
              delivery: { channelIds: [1] },
            },
          },
        })}
      />,
    );
    const line = screen.getByText(/^other: \{"deep":"y/);
    expect(line.textContent?.endsWith('…')).toBe(true);
    expect(line.textContent?.length).toBeLessThan(230);
    expect(screen.queryByText(/other\.deep:/)).toBeNull();
    expect(screen.getByText('definition.markdown: 短')).toBeInTheDocument();
    expect(screen.getByText('delivery.channelIds: [1]')).toBeInTheDocument();
  });

  it('8 行上限与「显示全部 N 项」不变，折叠块内换行不增加行数', () => {
    const body: Record<string, unknown> = {};
    for (let index = 1; index <= 7; index += 1) body[`k${index}`] = `v${index}`;
    body.definition = { markdown: '行一\n行二\n行三\n行四\n行五\n行六\n行七\n行八\n行九' };
    body.delivery = { deepLink: true };
    renderWithProviders(<ProposalContent proposal={proposal({ payload: { body } })} />);
    expect(screen.getByText('显示全部 9 项')).toBeInTheDocument();
    expect(screen.getByTestId('proposal-fold-text')).toBeInTheDocument();
  });
});

describe('create 类待审批卡片默认展开（S4）', () => {
  it('待审批 create 提案可见 definition.markdown / proposal-fold-text', () => {
    const markdown = '# 复盘正文\n\n多行内容';
    const createProposal = proposal({
      id: 10,
      kind: 'create',
      status: 'awaiting_approval',
      payload: { body: { definition: { markdown } } },
    });
    renderWithProviders(<ProposalsSection proposals={[createProposal]} actions={actions} />);
    expect(screen.getByTestId('proposal-card')).toBeInTheDocument();
    expect(screen.queryByText(/内容已收起/)).toBeNull();
    expect(screen.getByText('definition.markdown:')).toBeInTheDocument();
    expect(screen.getByTestId('proposal-fold-text')).toBeInTheDocument();
  });

  it('待审批非 create 提案默认收起并提示展开入口', () => {
    const updateProposal = proposal({
      id: 11,
      kind: 'update',
      status: 'awaiting_approval',
      payload: { body: { title: '新标题' } },
    });
    renderWithProviders(<ProposalsSection proposals={[updateProposal]} actions={actions} />);
    expect(screen.getByTestId('proposal-card')).toBeInTheDocument();
    expect(screen.getByText('内容已收起，点「查看改动与影响」展开')).toBeInTheDocument();
    expect(screen.queryByText(/definition\.markdown/)).toBeNull();
  });

  it("timeline-group 与 run-view-parts 两处均含 proposal.kind === 'create' 默认展开", () => {
    const timeline = readFileSync(join(import.meta.dirname, 'timeline-group.tsx'), 'utf8');
    const runView = readFileSync(join(import.meta.dirname, 'run-view-parts.tsx'), 'utf8');
    expect(timeline).toContain("proposal.kind === 'create'");
    expect(runView).toContain("proposal.kind === 'create'");
  });
});
