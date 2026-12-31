import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { B4MaintenanceWindowView, B4StatusEventView } from '@/lib/contracts/generated';
import type { MonitorItem } from '../monitor-types';
import { MaintenanceForm } from './maintenance-form';
import { StatusEventForm } from './status-event-form';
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

function monitorItem(id: number, name: string, group = ''): MonitorItem {
  return {
    id,
    name,
    group,
    type: 'http',
    status: 'up',
    targetSummary: `https://example.com/${id}`,
    method: 'GET',
    expectedStatus: 200,
    intervalSeconds: 60,
    timeoutSeconds: 10,
    retries: 0,
    notifyEnabled: true,
    enabled: true,
    lastCheckedAt: null,
    lastResponseMs: null,
    lastErrorType: '',
    lastFailureReason: '',
    lastHttpStatus: 200,
    certExpiresAt: null,
    assertionCount: 0,
    assertions: null,
    maintenance: null,
    availability24h: null,
    availability30d: null,
    heartbeats: [],
  };
}

function futureWindow(overrides: Partial<B4MaintenanceWindowView> = {}): B4MaintenanceWindowView {
  const startsAt = new Date(Date.now() + 3_600_000).toISOString();
  const endsAt = new Date(Date.now() + 7_200_000).toISOString();
  return window({ startsAt, endsAt, ...overrides });
}

function makeData(overrides: Record<string, unknown> = {}) {
  return {
    eventsQuery: { isPending: false, isError: false, refetch: vi.fn() },
    windowsQuery: { isPending: false, isError: false, refetch: vi.fn() },
    locateQuery: {
      isPending: false,
      isError: false,
      data: { data: event() },
      error: null,
      refetch: vi.fn(),
    },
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
    expect(
      screen.getByText('结束时仍离线只补发一次离线通知，投递失败稍后重试。'),
    ).toBeInTheDocument();
  });
});

describe('事件与维护对话框 · 维护列表文案', () => {
  it('维护列表使用服务端 scopeLabel，为空时回退，空态文案覆盖离线/恢复/证书', async () => {
    const user = userEvent.setup();
    mockedData.mockReturnValue(
      makeData({
        windows: [
          window({
            id: 10,
            title: '不可用窗口',
            scopeType: 'monitors',
            scopeMonitorIds: [1],
            scopeLabel: '指定服务（不可用）',
          }),
          window({
            id: 11,
            title: '回退窗口',
            status: 'upcoming',
            scopeType: 'monitors',
            scopeMonitorIds: [1],
            scopeLabel: '',
          }),
        ],
      }) as never,
    );
    const { rerender } = render(
      <StatusEventsDialog open onClose={vi.fn()} monitors={[]} groups={[]} statusPageEnabled />,
    );
    await user.click(screen.getByRole('tab', { name: /维护窗口/ }));
    expect(screen.getByText('范围：指定服务（不可用）')).toBeInTheDocument();
    expect(screen.getByText('范围：1 个服务')).toBeInTheDocument();

    mockedData.mockReturnValue(makeData({ events: [], eventsTotal: 0, windows: [] }) as never);
    rerender(
      <StatusEventsDialog open onClose={vi.fn()} monitors={[]} groups={[]} statusPageEnabled />,
    );
    expect(
      await screen.findByText('计划维护时创建窗口；期间不发送离线、恢复与证书通知。'),
    ).toBeInTheDocument();
  });
});

describe('事件与维护对话框 · 事件范围文案', () => {
  it('事件列表使用服务端 scopeLabel（范围不可用）', () => {
    mockedData.mockReturnValue(
      makeData({
        events: [
          event({
            scopeType: 'monitors',
            scopeMonitorIds: [1],
            scopeLabel: '范围不可用',
          }),
        ],
      }) as never,
    );
    render(
      <StatusEventsDialog open onClose={vi.fn()} monitors={[]} groups={[]} statusPageEnabled />,
    );
    expect(screen.getByText(/影响：范围不可用/)).toBeInTheDocument();
  });
});

describe('事件与维护对话框 · 状态页关闭', () => {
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
    expect(
      screen.getByText(
        '结束时间改为现在；范围恢复通知判定，仍离线只补发一次离线通知，投递失败稍后重试；公开页最多 30 秒后更新。',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '提前结束' }));
    await waitFor(() => expect(data.endWindow).toHaveBeenCalledWith(9, 'NAS 升级'));
  });
});

describe('事件与维护表单 · M16 关联监控删除 1', () => {
  it('编辑事件：部分缺失提示并在提交时剔除已删 ID', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <StatusEventForm
        event={event({ scopeType: 'monitors', scopeMonitorIds: [1, 2], scopeLabel: '2 个服务' })}
        monitors={[monitorItem(2, '监控 B'), monitorItem(3, '监控 C')]}
        groups={[]}
        saving={false}
        serverError={null}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText('1 个原关联监控不存在，保存时移除。')).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    expect(screen.getByRole('checkbox', { name: '监控 B' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '监控 C' })).not.toBeChecked();
    await user.click(screen.getByTestId('action-save-event'));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ scopeType: 'monitors', scopeMonitorIds: [2] }),
      ),
    );
  });
});

describe('事件与维护表单 · M16 关联监控删除 2', () => {
  it('编辑事件：取消所有现存监控报错，重选后只提交现存 ID', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <StatusEventForm
        event={event({ scopeType: 'monitors', scopeMonitorIds: [1, 2], scopeLabel: '2 个服务' })}
        monitors={[monitorItem(2, '监控 B'), monitorItem(3, '监控 C')]}
        groups={[]}
        saving={false}
        serverError={null}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('checkbox', { name: '监控 B' }));
    await user.click(screen.getByTestId('action-save-event'));
    expect(await screen.findByText('请选择至少一个服务')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox', { name: '监控 C' }));
    await user.click(screen.getByTestId('action-save-event'));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ scopeType: 'monitors', scopeMonitorIds: [3] }),
      ),
    );
  });
});

describe('事件与维护表单 · M16 关联监控删除 3', () => {
  it('编辑事件：原关联全部删除时提示、保持指定服务并可保存空范围', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <StatusEventForm
        event={event({
          scopeType: 'monitors',
          scopeMonitorIds: [1, 2],
          scopeLabel: '范围不可用',
        })}
        monitors={[monitorItem(3, '监控 C')]}
        groups={[]}
        saving={false}
        serverError={null}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByText('原关联监控全部不存在，范围不可用；可重选现有监控恢复，其他字段仍可保存。'),
    ).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '指定服务' })).toBeChecked();
    await user.click(screen.getByTestId('action-save-event'));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ scopeType: 'monitors', scopeMonitorIds: [] }),
      ),
    );
  });
});

describe('事件与维护表单 · M16 关联监控删除 4', () => {
  it('编辑事件：全部删除后重选或切换范围类型都会恢复严格校验', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <StatusEventForm
        event={event({ scopeType: 'monitors', scopeMonitorIds: [1, 2] })}
        monitors={[monitorItem(3, '监控 C')]}
        groups={[]}
        saving={false}
        serverError={null}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('checkbox', { name: '监控 C' }));
    await user.click(screen.getByRole('checkbox', { name: '监控 C' }));
    await user.click(screen.getByTestId('action-save-event'));
    expect(await screen.findByText('请选择至少一个服务')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    await user.click(screen.getByRole('radio', { name: '全部服务' }));
    await user.click(screen.getByRole('radio', { name: '指定服务' }));
    await user.click(screen.getByTestId('action-save-event'));
    expect(screen.getByText('请选择至少一个服务')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox', { name: '监控 C' }));
    await user.click(screen.getByTestId('action-save-event'));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ scopeType: 'monitors', scopeMonitorIds: [3] }),
      ),
    );
  });
});

describe('事件与维护表单 · M16 关联监控删除 5', () => {
  it('编辑事件：原分组不存在时保留原值并就近报错，重选后可保存', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <StatusEventForm
        event={event({
          scopeType: 'group',
          scopeGroup: 'old-group',
          scopeLabel: '分组「old-group」',
        })}
        monitors={[]}
        groups={['new-group']}
        saving={false}
        serverError={null}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText('原分组不存在，请重新选择。')).toBeInTheDocument();
    expect(screen.getByTestId('field-scope-group')).toHaveValue('old-group');
    await user.click(screen.getByTestId('action-save-event'));
    expect(await screen.findByText('分组不存在，请重新选择')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    await user.selectOptions(screen.getByTestId('field-scope-group'), 'new-group');
    await user.click(screen.getByTestId('action-save-event'));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ scopeType: 'group', scopeGroup: 'new-group' }),
      ),
    );
  });
});

describe('事件与维护表单 · M16 关联监控删除 6', () => {
  it('新建事件：分组为空与监控为空分别校验', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <StatusEventForm
        monitors={[monitorItem(1, '监控 A')]}
        groups={['g1']}
        saving={false}
        serverError={null}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    await user.type(screen.getByTestId('field-event-title'), '新事件');
    await user.click(screen.getByRole('radio', { name: '分组' }));
    await user.click(screen.getByTestId('action-save-event'));
    expect(await screen.findByRole('alert')).toHaveTextContent('请选择分组');
    await user.click(screen.getByRole('radio', { name: '指定服务' }));
    await user.click(screen.getByTestId('action-save-event'));
    expect(await screen.findByRole('alert')).toHaveTextContent('请选择至少一个服务');
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe('事件与维护表单 · M16 关联监控删除 7', () => {
  it('编辑维护窗：部分缺失剔除已删 ID，全部缺失允许空范围保存', async () => {
    const user = userEvent.setup();
    const partialSubmit = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(
      <MaintenanceForm
        window={futureWindow({
          scopeType: 'monitors',
          scopeMonitorIds: [1, 2],
          scopeLabel: '2 个服务',
        })}
        monitors={[monitorItem(2, '监控 B'), monitorItem(3, '监控 C')]}
        groups={[]}
        saving={false}
        serverError={null}
        onSubmit={partialSubmit}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText('1 个原关联监控不存在，保存时移除。')).toBeInTheDocument();
    await user.click(screen.getByTestId('action-save-maintenance'));
    await waitFor(() =>
      expect(partialSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ scopeType: 'monitors', scopeMonitorIds: [2] }),
      ),
    );
    unmount();

    const emptySubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <MaintenanceForm
        window={futureWindow({
          scopeType: 'monitors',
          scopeMonitorIds: [1, 2],
          scopeLabel: '指定服务（不可用）',
        })}
        monitors={[monitorItem(3, '监控 C')]}
        groups={[]}
        saving={false}
        serverError={null}
        onSubmit={emptySubmit}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByText('原关联监控全部不存在，范围不可用；可重选现有监控恢复，其他字段仍可保存。'),
    ).toBeInTheDocument();
    await user.click(screen.getByTestId('action-save-maintenance'));
    await waitFor(() =>
      expect(emptySubmit).toHaveBeenCalledWith(
        expect.objectContaining({ scopeType: 'monitors', scopeMonitorIds: [] }),
      ),
    );
  });
});

describe('事件与维护表单 · M16 关联监控删除 8', () => {
  it('编辑维护窗：原分组不存在时就近报错', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <MaintenanceForm
        window={futureWindow({
          scopeType: 'group',
          scopeGroup: 'old-group',
          scopeLabel: '分组「old-group」',
        })}
        monitors={[]}
        groups={['new-group']}
        saving={false}
        serverError={null}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText('原分组不存在，请重新选择。')).toBeInTheDocument();
    await user.click(screen.getByTestId('action-save-maintenance'));
    expect(await screen.findByText('分组不存在，请重新选择')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

const ALL_MISSING_NOTICE =
  '原关联监控全部不存在，范围不可用；可重选现有监控恢复，其他字段仍可保存。';

function eventFormProps(
  eventView: B4StatusEventView,
  onSubmit: (input: Record<string, unknown>) => Promise<void>,
) {
  return {
    event: eventView,
    monitors: [monitorItem(3, '监控 C')],
    groups: [],
    saving: false,
    serverError: null,
    onSubmit,
    onCancel: vi.fn(),
  };
}

function maintenanceFormProps(
  windowView: B4MaintenanceWindowView,
  onSubmit: (input: Record<string, unknown>) => Promise<void>,
) {
  return {
    window: windowView,
    monitors: [monitorItem(3, '监控 C')],
    groups: [],
    saving: false,
    serverError: null,
    onSubmit,
    onCancel: vi.fn(),
  };
}

it('M16 两次编辑：事件全部已删首次保存空范围后再次编辑仅改标题可保存并保持提示', async () => {
  const user = userEvent.setup();
  const firstSubmit = vi.fn().mockResolvedValue(undefined);
  const firstEvent = event({
    title: '原事件',
    scopeType: 'monitors',
    scopeMonitorIds: [1, 2],
    scopeLabel: '2 个服务',
  });
  const { unmount } = render(<StatusEventForm {...eventFormProps(firstEvent, firstSubmit)} />);
  expect(screen.getByText(ALL_MISSING_NOTICE)).toBeInTheDocument();
  await user.click(screen.getByTestId('action-save-event'));
  await waitFor(() => expect(firstSubmit).toHaveBeenCalled());
  const firstPayload = firstSubmit.mock.calls[0][0] as {
    scopeType: 'monitors';
    scopeMonitorIds: number[];
  };
  expect(firstPayload).toMatchObject({ scopeType: 'monitors', scopeMonitorIds: [] });
  unmount();

  const secondSubmit = vi.fn().mockResolvedValue(undefined);
  const savedEvent = event({
    title: '第一次保存',
    scopeType: firstPayload.scopeType,
    scopeMonitorIds: firstPayload.scopeMonitorIds,
    scopeLabel: '范围不可用',
  });
  render(<StatusEventForm {...eventFormProps(savedEvent, secondSubmit)} />);
  expect(screen.getByText(ALL_MISSING_NOTICE)).toBeInTheDocument();
  const titleInput = screen.getByTestId('field-event-title');
  await user.clear(titleInput);
  await user.type(titleInput, '第二次保存');
  await user.click(screen.getByTestId('action-save-event'));
  await waitFor(() =>
    expect(secondSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ title: '第二次保存', scopeType: 'monitors', scopeMonitorIds: [] }),
    ),
  );
});

it('M16 两次编辑：事件已保存不可用空范围显式勾选现存监控再清空仍严格校验', async () => {
  const user = userEvent.setup();
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const savedEvent = event({
    title: '第一次保存',
    scopeType: 'monitors',
    scopeMonitorIds: [],
    scopeLabel: '范围不可用',
  });
  render(<StatusEventForm {...eventFormProps(savedEvent, onSubmit)} />);
  await user.click(screen.getByRole('checkbox', { name: '监控 C' }));
  await user.click(screen.getByRole('checkbox', { name: '监控 C' }));
  await user.click(screen.getByTestId('action-save-event'));
  expect(await screen.findByText('请选择至少一个服务')).toBeInTheDocument();
  expect(onSubmit).not.toHaveBeenCalled();
});

it('M16 两次编辑：维护窗全部已删首次保存空范围后再次编辑仅改标题可保存并保持提示', async () => {
  const user = userEvent.setup();
  const savedWindow = futureWindow({
    title: '原维护',
    scopeType: 'monitors',
    scopeMonitorIds: [1, 2],
    scopeLabel: '2 个服务',
  });
  const firstSubmit = vi.fn().mockResolvedValue(undefined);
  const { unmount } = render(
    <MaintenanceForm {...maintenanceFormProps(savedWindow, firstSubmit)} />,
  );
  expect(screen.getByText(ALL_MISSING_NOTICE)).toBeInTheDocument();
  await user.click(screen.getByTestId('action-save-maintenance'));
  await waitFor(() => expect(firstSubmit).toHaveBeenCalled());
  const firstPayload = firstSubmit.mock.calls[0][0] as {
    scopeType: 'monitors';
    scopeMonitorIds: number[];
    startsAt: string;
    endsAt: string;
    note: string;
  };
  expect(firstPayload).toMatchObject({ scopeType: 'monitors', scopeMonitorIds: [] });
  unmount();

  const secondSubmit = vi.fn().mockResolvedValue(undefined);
  const persistedWindow: B4MaintenanceWindowView = {
    ...savedWindow,
    title: '第一次保存',
    scopeType: firstPayload.scopeType,
    scopeMonitorIds: firstPayload.scopeMonitorIds,
    scopeGroup: '',
    scopeLabel: '指定服务（不可用）',
    startsAt: firstPayload.startsAt,
    endsAt: firstPayload.endsAt,
    note: firstPayload.note,
  };
  render(<MaintenanceForm {...maintenanceFormProps(persistedWindow, secondSubmit)} />);
  expect(screen.getByText(ALL_MISSING_NOTICE)).toBeInTheDocument();
  const titleInput = screen.getByTestId('field-maintenance-title');
  await user.clear(titleInput);
  await user.type(titleInput, '第二次保存');
  await user.click(screen.getByTestId('action-save-maintenance'));
  await waitFor(() =>
    expect(secondSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ title: '第二次保存', scopeType: 'monitors', scopeMonitorIds: [] }),
    ),
  );
});

it('M16 两次编辑：维护窗已保存不可用空范围显式勾选现存监控再清空仍严格校验', async () => {
  const user = userEvent.setup();
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const savedWindow = futureWindow({
    title: '第一次保存',
    scopeType: 'monitors',
    scopeMonitorIds: [],
    scopeLabel: '指定服务（不可用）',
  });
  render(<MaintenanceForm {...maintenanceFormProps(savedWindow, onSubmit)} />);
  await user.click(screen.getByRole('checkbox', { name: '监控 C' }));
  await user.click(screen.getByRole('checkbox', { name: '监控 C' }));
  await user.click(screen.getByTestId('action-save-maintenance'));
  expect(await screen.findByText('请选择至少一个服务')).toBeInTheDocument();
  expect(onSubmit).not.toHaveBeenCalled();
});

describe('事件与维护对话框 · 置顶定位块（U3 / N4）', () => {
  it('合法 event：定位块默认展开、accent 高亮、列表去重（event-title 唯一）', () => {
    const data = makeData({
      events: [event({ id: 521, title: '定位事件' }), event({ id: 522, title: '其他事件' })],
      eventsTotal: 2,
      locateQuery: {
        isPending: false,
        isError: false,
        data: { data: event({ id: 521, title: '定位事件' }) },
        error: null,
        refetch: vi.fn(),
      },
    });
    mockedData.mockReturnValue(data as never);
    render(
      <StatusEventsDialog
        open
        onClose={vi.fn()}
        locateEventId={521}
        monitors={[]}
        groups={[]}
        statusPageEnabled
      />,
    );
    expect(mockedData).toHaveBeenCalledWith(true, 1, 521);
    const locate = screen.getByTestId('status-event-locate');
    expect(locate).toHaveTextContent('定位到事件 #521');
    const row = screen.getByTestId('status-event-locate-row');
    expect(row).toHaveTextContent('定位事件');
    // 默认展开进展记录（aria-expanded=true 且时间线可见）。
    const expand = within(row).getByRole('button', { name: /进展记录/ });
    expect(expand).toHaveAttribute('aria-expanded', 'true');
    expect(row).toHaveTextContent('正在排查');
    expect(row.querySelector('article')?.className).toContain('border-accent');
    // 列表去重：同一事件只在定位块出现一次，DOM id 唯一。
    expect(screen.getAllByText('定位事件')).toHaveLength(1);
    expect(screen.getAllByText('其他事件')).toHaveLength(1);
    expect(document.querySelectorAll('#event-title-521')).toHaveLength(1);
  });

  it('读取中：定位槽骨架', () => {
    mockedData.mockReturnValue(
      makeData({
        locateQuery: { isPending: true, isError: false, data: undefined, refetch: vi.fn() },
      }) as never,
    );
    render(
      <StatusEventsDialog
        open
        onClose={vi.fn()}
        locateEventId={521}
        monitors={[]}
        groups={[]}
        statusPageEnabled
      />,
    );
    expect(screen.getByTestId('status-event-locate-skeleton')).toHaveAttribute('aria-busy', 'true');
  });
});

describe('事件与维护对话框 · 定位块 404 与错误态（U3）', () => {
  it('404：显示「事件不存在或超出保留期」，列表照常', () => {
    mockedData.mockReturnValue(
      makeData({
        locateQuery: {
          isPending: false,
          isError: true,
          data: undefined,
          error: { status: 404 },
          refetch: vi.fn(),
        },
      }) as never,
    );
    render(
      <StatusEventsDialog
        open
        onClose={vi.fn()}
        locateEventId={521}
        monitors={[]}
        groups={[]}
        statusPageEnabled
      />,
    );
    expect(screen.getByTestId('status-event-locate-missing')).toHaveTextContent(
      '事件不存在或超出保留期',
    );
    expect(screen.getByText('家庭网络中断')).toBeInTheDocument();
  });

  it('其他读取失败：InlineError「事件读取失败」+ 重试', async () => {
    const user = userEvent.setup();
    const refetch = vi.fn();
    mockedData.mockReturnValue(
      makeData({
        locateQuery: {
          isPending: false,
          isError: true,
          data: undefined,
          error: { status: 500 },
          refetch,
        },
      }) as never,
    );
    render(
      <StatusEventsDialog
        open
        onClose={vi.fn()}
        locateEventId={521}
        monitors={[]}
        groups={[]}
        statusPageEnabled
      />,
    );
    const error = screen.getByTestId('status-event-locate-error');
    expect(error).toHaveTextContent('事件读取失败');
    await user.click(within(error).getByRole('button', { name: '重试' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

describe('事件与维护对话框 · 无 event 参数（U3）', () => {
  it('无 event 参数不渲染定位槽（既有弹窗原样）', () => {
    mockedData.mockReturnValue(makeData() as never);
    render(
      <StatusEventsDialog open onClose={vi.fn()} monitors={[]} groups={[]} statusPageEnabled />,
    );
    expect(screen.queryByTestId('status-event-locate')).toBeNull();
  });
});
