import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ServerEditorConfirmations } from './servers/server-editor-dialog';
import { AggregationEditorConfirmations } from './aggregations/aggregation-editor-dialog';
import { MemberEditorConfirmations } from './aggregations/member-editor-dialog';
import { StatusPageDangerZone } from '@/pages/monitor/services/status-page-sections';
import { StatusPageDangerConfirm } from '@/pages/monitor/services/status-page-danger-confirm';

function baseEditor(extra: Record<string, unknown> = {}) {
  return {
    clearTarget: null,
    setClearTarget: vi.fn(),
    slugConfirmOpen: true,
    setSlugConfirmOpen: vi.fn(),
    discardOpen: false,
    setDiscardOpen: vi.fn(),
    discard: vi.fn(),
    submit: vi.fn(),
    ...extra,
  } as never;
}

describe('公开 slug 例外入口文案（R19）', () => {
  it('MCP 服务确认框保留二次确认并明确旧地址立即失效', () => {
    render(
      <ServerEditorConfirmations editor={baseEditor()} server={{ slug: 'demo-server' } as never} />,
    );
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('修改公开 slug？')).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        '旧地址 /mcp/s/demo-server 会立即失效并返回 404，需要重新分发客户端配置。',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '确认修改' })).toBeInTheDocument();
  });
  it('MCP 聚合确认框文案一致', () => {
    render(
      <AggregationEditorConfirmations
        editor={baseEditor()}
        aggregation={{ slug: 'demo-agg' } as never}
      />,
    );
    const dialog = screen.getByRole('alertdialog');
    expect(
      within(dialog).getByText(
        '旧地址 /mcp/g/demo-agg 会立即失效并返回 404，需要重新分发客户端配置。',
      ),
    ).toBeInTheDocument();
  });
  it('MCP 成员确认框提示旧工具名前缀立即失效', () => {
    render(
      <MemberEditorConfirmations editor={baseEditor()} member={{ slug: 'demo-member' } as never} />,
    );
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('修改成员 slug？')).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        '旧工具名前缀「demo-member__」会立即失效，聚合工具开关需要重新确认；客户端需要更新配置。',
      ),
    ).toBeInTheDocument();
  });
  it('状态页重置保留危险确认、区块提示与新文案', () => {
    const view = render(
      <StatusPageDangerZone enabled dangerSaving={false} onReset={vi.fn()} onRotate={vi.fn()} />,
    );
    expect(
      view.getByText('重置地址后旧地址立即 404，无法恢复；轮换 token 后分发出去的链接失效。'),
    ).toBeInTheDocument();
    expect(view.getByRole('button', { name: '重置地址' })).toBeInTheDocument();
    view.unmount();
    render(
      <StatusPageDangerConfirm confirmAction="reset" onOpenChange={vi.fn()} onConfirm={vi.fn()} />,
    );
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('重置状态页地址？')).toBeInTheDocument();
    expect(
      within(dialog).getByText('重置后旧地址立即 404，无法恢复；新地址会重新生成。'),
    ).toBeInTheDocument();
  });
});
