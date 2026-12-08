import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { B4MaintenanceWindowView, B4StatusEventView } from '@/lib/contracts/generated';
import { StatusEventsDialog } from './status-events-dialog';
import { DialogConfirm } from './status-events-dialog-views';
import { useStatusEventsData } from './status-events-hooks';

vi.mock('./status-events-hooks', () => ({
  EVENTS_PAGE_SIZE: 20,
  useStatusEventsData: vi.fn(),
}));

const mockedData = vi.mocked(useStatusEventsData);

function event(overrides: Partial<B4StatusEventView> = {}): B4StatusEventView {
  return {
    id: 1,
    title: '家庭网络中断',
    status: 'investigating',
    statusLabel: '调查中',
    scopeType: 'all',
    scopeMonitorIds: [],
    scopeGroup: '',
    scopeLabel: '全部服务',
    createdAt: '2026-12-08T00:00:00.000Z',
    updatedAt: '2026-12-08T00:00:00.000Z',
    resolvedAt: null,
    updates: [
      {
        status: 'investigating',
        statusLabel: '调查中',
        note: '正在排查',
        createdAt: '2026-12-08T00:00:00.000Z',
      },
    ],
    updateCount: 1,
    latestNote: '正在排查',
    latestAt: '2026-12-08T00:00:00.000Z',
    ...overrides,
  };
}

function window(overrides: Partial<B4MaintenanceWindowView> = {}): B4MaintenanceWindowView {
  return {
    id: 9,
    title: 'NAS 升级',
    scopeType: 'all',
    scopeMonitorIds: [],
    scopeGroup: '',
    scopeLabel: '全部服务',
    startsAt: '2026-12-08T00:00:00.000Z',
    endsAt: '2026-12-08T01:00:00.000Z',
    note: '',
    status: 'active',
    createdAt: '2026-12-08T00:00:00.000Z',
    updatedAt: '2026-12-08T00:00:00.000Z',
    ...overrides,
  };
}

function makeData(overrides: Record<string, unknown> = {}) {
  return {
    eventsQuery: { isPending: false, isError: false, refetch: vi.fn() },
    windowsQuery: { isPending: false, isError: false, refetch: vi.fn() },
    events: [event()],
    eventsTotal: 1,
    windows: [window()],
    createEvent: vi.fn(),
    updateEvent: vi.fn(),
    progressEvent: vi.fn(),
    deleteEvent: vi.fn(),
    createWindow: vi.fn(),
    updateWindow: vi.fn(),
    endWindow: vi.fn(),
    deleteWindow: vi.fn(),
    invalidateAll: vi.fn(),
    ...overrides,
  };
}

describe('事件与维护对话框', () => {
  beforeEach(() => {
    mockedData.mockReturnValue(makeData() as never);
  });

  it('列表四态：事件/维护窗口分区与空态', async () => {
    const user = userEvent.setup();
    render(
      <StatusEventsDialog open onClose={vi.fn()} monitors={[]} groups={[]} statusPageEnabled />,
    );
    expect(screen.getByText('家庭网络中断')).toBeInTheDocument();
    expect(screen.getByText('进行中')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /维护窗口/ }));
    expect(screen.getByText('NAS 升级')).toBeInTheDocument();
    expect(screen.getByText('多个窗口重叠时，任一覆盖即处于维护中。')).toBeInTheDocument();
  });

  it('状态页关闭时提示不公开；空事件显示创建入口', async () => {
    mockedData.mockReturnValue(makeData({ events: [], eventsTotal: 0, windows: [] }) as never);
    render(
      <StatusEventsDialog
        open
        onClose={vi.fn()}
        monitors={[]}
        groups={[]}
        statusPageEnabled={false}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('公开状态页未启用；事件与维护不会公开。');
    expect(screen.getByText('还没有事件')).toBeInTheDocument();
    expect(screen.getByTestId('action-create-event')).toBeInTheDocument();
  });
});

describe('事件与维护对话框 · 表单', () => {
  it('新建事件校验标题并提交范围', async () => {
    const user = userEvent.setup();
    const data = makeData();
    mockedData.mockReturnValue(data as never);
    render(
      <StatusEventsDialog open onClose={vi.fn()} monitors={[]} groups={[]} statusPageEnabled />,
    );
    await user.click(screen.getByTestId('action-create-event'));
    expect(screen.getByTestId('field-event-title')).toBeInTheDocument();
    await user.click(screen.getByTestId('action-save-event'));
    expect(await screen.findByText('标题不能为空')).toBeInTheDocument();
    await user.type(screen.getByTestId('field-event-title'), '新事件');
    await user.click(screen.getByTestId('action-save-event'));
    await waitFor(() =>
      expect(data.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({ title: '新事件', scopeType: 'all' }),
      ),
    );
  });

  it('更新进展：仅追加说明需填写说明，标记恢复提交 resolved', async () => {
    const user = userEvent.setup();
    const data = makeData();
    mockedData.mockReturnValue(data as never);
    render(
      <StatusEventsDialog open onClose={vi.fn()} monitors={[]} groups={[]} statusPageEnabled />,
    );
    await user.click(screen.getByTestId('event-progress-1'));
    await user.click(screen.getByTestId('action-save-progress'));
    expect(await screen.findByText('仅追加说明时需要填写说明')).toBeInTheDocument();
    await user.selectOptions(screen.getByTestId('field-event-next-status'), 'resolved');
    await user.click(screen.getByTestId('action-save-progress'));
    await waitFor(() =>
      expect(data.progressEvent).toHaveBeenCalledWith(1, { status: 'resolved', note: '' }),
    );
  });
});

describe('事件与维护对话框 · 危险操作确认', () => {
  it('确认框：结束事件与提前结束维护文案与动作', async () => {
    const user = userEvent.setup();
    const data = makeData();
    const { rerender } = render(
      <DialogConfirm
        confirm={{ kind: 'end-event', event: event() }}
        data={data as never}
        setConfirm={vi.fn()}
        confirmSaving={false}
        setConfirmSaving={vi.fn()}
        confirmError={null}
        setConfirmError={vi.fn()}
      />,
    );
    expect(screen.getByText('结束事件？')).toBeInTheDocument();
    expect(
      screen.getByText('标记为已恢复并记录结束时间；之后不可编辑或追加说明。'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '结束事件' }));
    await waitFor(() => expect(data.progressEvent).toHaveBeenCalledWith(1, { status: 'resolved' }));
    rerender(
      <DialogConfirm
        confirm={{ kind: 'end-window', window: window() }}
        data={data as never}
        setConfirm={vi.fn()}
        confirmSaving={false}
        setConfirmSaving={vi.fn()}
        confirmError={null}
        setConfirmError={vi.fn()}
      />,
    );
    expect(screen.getByText('提前结束维护？')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '提前结束' }));
    await waitFor(() => expect(data.endWindow).toHaveBeenCalledWith(9, 'NAS 升级'));
  });
});
