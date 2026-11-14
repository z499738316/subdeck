import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { CheckFeedbackPanel, CompactCheckFeedback } from '@/components/mcp/check-feedback';
import { CheckResultDialog } from '@/components/mcp/check-result-dialog';
import type { CheckOutcome } from '@/components/mcp/check-model';

const base: CheckOutcome = {
  key: 'resource:2',
  name: 'GitHub MCP',
  status: 'on',
  toolCount: 4,
  diff: { added: ['get_user', 'list_items'], removed: ['old_tool'], toolCount: 5 },
};

describe('检查反馈面板', () => {
  it('shows diff counts and expands tool names', async () => {
    const user = userEvent.setup();
    const many: CheckOutcome = {
      ...base,
      diff: {
        added: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'],
        removed: ['old_tool'],
        toolCount: 7,
      },
    };
    renderWithProviders(<CheckFeedbackPanel outcome={many} onDismiss={() => {}} />);
    expect(screen.getByText('工具已更新')).toBeInTheDocument();
    expect(screen.getByText('新增 6 个工具，默认关闭')).toBeInTheDocument();
    expect(screen.getByText('删除 1 个工具，开关已清理')).toBeInTheDocument();
    expect(screen.getByText('当前工具总数 7')).toBeInTheDocument();
    expect(screen.getByText('a1')).toBeInTheDocument();
    expect(screen.queryByText('a6')).toBeNull();

    await user.click(screen.getByRole('button', { name: /展开全部/ }));
    expect(screen.getByText('a6')).toBeInTheDocument();
  });

  it('keeps warn/bad copy without added or removed names', () => {
    const warn: CheckOutcome = {
      ...base,
      status: 'warn',
      diff: undefined,
      errorCode: 'upstream_protocol_error',
    };
    renderWithProviders(<CheckFeedbackPanel outcome={warn} onDismiss={() => {}} />);
    expect(screen.getByText('检查有警告')).toBeInTheDocument();
    expect(screen.getByText('错误类别：协议不兼容')).toBeInTheDocument();
    expect(
      screen.getByText('工具列表不完整，未计算删除、未清理开关；旧缓存继续生效。'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/新增 \d+ 个工具/)).toBeNull();
  });
});

describe('检查恢复与紧凑反馈', () => {
  it('renders recovery copy and closes without bubbling to the card', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    const onCardClick = vi.fn();
    renderWithProviders(
      <div onClick={onCardClick}>
        <CheckFeedbackPanel
          outcome={{ ...base, recovered: true, diff: undefined }}
          onDismiss={onDismiss}
        />
      </div>,
    );
    expect(screen.getByText('检查已恢复')).toBeInTheDocument();
    expect(screen.getByText('上游已恢复，工具缓存已更新。')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '关闭检查结果' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onCardClick).not.toHaveBeenCalled();
  });

  it('shows a single-line summary for compact cards', () => {
    const { rerender } = renderWithProviders(<CompactCheckFeedback outcome={base} />);
    expect(screen.getByText('新增 2 · 删除 1')).toBeInTheDocument();
    rerender(<CompactCheckFeedback outcome={{ ...base, status: 'bad', diff: undefined }} />);
    expect(screen.getByText('检查失败')).toBeInTheDocument();
    rerender(<CompactCheckFeedback outcome={{ ...base, status: 'on', recovered: true }} />);
    expect(screen.getByText('已恢复')).toBeInTheDocument();
  });
});

describe('聚合检查结果弹窗', () => {
  it('lists every member with status copy and collapses names by default', () => {
    const outcomes: CheckOutcome[] = [
      base,
      { key: 'a:1', name: '成员 B', status: 'bad', toolCount: 0, errorCode: 'auth' },
      { key: 'a:2', name: '成员 C', status: 'warn', toolCount: 3 },
    ];
    renderWithProviders(
      <CheckResultDialog
        open
        onOpenChange={() => {}}
        aggregationName="我的聚合"
        outcomes={outcomes}
      />,
    );
    expect(screen.getByText('聚合检查结果 · 我的聚合')).toBeInTheDocument();
    expect(
      screen.getByText('本次检查包含 3 个成员；仅展示本次结果，关闭后不保留。'),
    ).toBeInTheDocument();
    expect(screen.getByText('成员 B')).toBeInTheDocument();
    expect(screen.getByText('本次未更新缓存')).toBeInTheDocument();
    expect(screen.getByText('未计算删除')).toBeInTheDocument();
    expect(screen.getByText('错误类别：鉴权失败')).toBeInTheDocument();
    expect(screen.getByText('新增 2 / 删除 1')).toBeInTheDocument();
    expect(screen.getByText('新增 2 个 · 工具名').closest('details')).not.toHaveAttribute('open');
  });
});
