import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MonitorItem, MonitorMutationInput } from '../monitor-types';
import {
  ServiceMonitorFormDialog,
  type ServiceMonitorFormDialogProps,
} from './service-monitor-form-dialog';

function makeMonitor(overrides: Partial<MonitorItem> = {}): MonitorItem {
  return {
    id: 5,
    name: 'NAS 面板',
    group: '家庭',
    type: 'http',
    status: 'up',
    targetSummary: 'https://nas.example.com:5001',
    method: 'GET',
    expectedStatus: 200,
    intervalSeconds: 60,
    timeoutSeconds: 10,
    retries: 2,
    notifyEnabled: true,
    enabled: true,
    lastCheckedAt: null,
    lastResponseMs: 42,
    lastErrorType: '',
    lastFailureReason: '',
    assertionCount: 0,
    assertions: null,
    maintenance: null,
    lastHttpStatus: 200,
    certExpiresAt: null,
    availability24h: 100,
    availability30d: 100,
    heartbeats: [],
    ...overrides,
  };
}

function renderForm(overrides: Partial<ServiceMonitorFormDialogProps> = {}) {
  const props: ServiceMonitorFormDialogProps = {
    open: true,
    monitor: null,
    initialTarget: null,
    targetLoading: false,
    targetError: null,
    existingNames: [],
    limitReached: false,
    onRetryTarget: vi.fn(),
    onClose: vi.fn(),
    onSave: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  const view = render(<ServiceMonitorFormDialog {...props} />);
  return { ...view, props };
}

describe('服务监控表单 · 基础字段', () => {
  it('默认 HTTP：类型三选一、方法/期望状态码、间隔与开关', () => {
    renderForm();
    expect(screen.getByRole('dialog', { name: '新增监控' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /HTTP/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /TCP/ })).not.toBeChecked();
    expect(screen.getByTestId('field-monitor-method')).toHaveValue('GET');
    expect(screen.getByTestId('field-monitor-expected')).toHaveValue('200');
    expect(screen.getByTestId('field-monitor-interval')).toHaveValue('60');
    expect(screen.getByTestId('field-monitor-timeout')).toHaveValue('10');
    expect(screen.getByTestId('field-monitor-retries')).toHaveValue('2');
    expect(screen.getByLabelText('通知')).not.toBeChecked();
    expect(screen.getByLabelText('启用')).toBeChecked();
  });

  it('类型切换：TCP/Ping 隐藏 HTTP 字段并更换目标提示', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole('radio', { name: /TCP/ }));
    expect(screen.queryByTestId('field-monitor-method')).toBeNull();
    expect(screen.getByTestId('field-monitor-target')).toHaveAttribute(
      'placeholder',
      'db.example.com:3306',
    );
    await user.click(screen.getByRole('radio', { name: /Ping/ }));
    expect(screen.getByTestId('field-monitor-target')).toHaveAttribute(
      'placeholder',
      'nas.example.com 或 192.0.2.10',
    );
  });

  it('空名/空目标就近报错且不提交', async () => {
    const user = userEvent.setup();
    const { props } = renderForm();
    await user.click(screen.getByTestId('action-save-monitor'));
    expect(screen.getByText('请输入监控名称')).toBeInTheDocument();
    expect(screen.getByText('请输入目标')).toBeInTheDocument();
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it('名称重复（不区分大小写）不提交', async () => {
    const user = userEvent.setup();
    const { props } = renderForm({ existingNames: ['NAS 面板'] });
    await user.type(screen.getByTestId('field-monitor-name'), 'nas 面板');
    await user.type(screen.getByTestId('field-monitor-target'), 'https://nas.example.com/health');
    await user.click(screen.getByTestId('action-save-monitor'));
    expect(screen.getByText('名称重复，请换一个')).toBeInTheDocument();
    expect(props.onSave).not.toHaveBeenCalled();
  });
});

describe('服务监控表单 · 通知默认值', () => {
  it('新建默认关闭通知：提交载荷 notifyEnabled=false', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderForm({ onSave });
    await user.type(screen.getByTestId('field-monitor-name'), '默认不通知');
    await user.type(screen.getByTestId('field-monitor-target'), 'https://nas.example.com/health');
    await user.click(screen.getByTestId('action-save-monitor'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].notifyEnabled).toBe(false);
  });

  it('手动打开通知后提交 notifyEnabled=true', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderForm({ onSave });
    await user.type(screen.getByTestId('field-monitor-name'), '开启通知');
    await user.type(screen.getByTestId('field-monitor-target'), 'https://nas.example.com/health');
    await user.click(screen.getByLabelText('通知'));
    await user.click(screen.getByTestId('action-save-monitor'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].notifyEnabled).toBe(true);
  });
});

describe('服务监控表单 · 提交与目标变更', () => {
  it('编辑改目标先弹确认，确认后带 confirmTargetChange 提交', async () => {
    const user = userEvent.setup();
    const monitor = makeMonitor();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderForm({
      monitor,
      initialTarget: 'https://nas.example.com:5001/health',
      onSave,
    });
    const target = screen.getByTestId('field-monitor-target');
    await waitFor(() => expect(target).toHaveValue('https://nas.example.com:5001/health'));
    await user.clear(target);
    await user.type(target, 'https://nas.example.com:5002/health');
    await user.click(screen.getByTestId('action-save-monitor'));
    expect(screen.getByTestId('dialog-target-confirm')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('action-confirm-target-change'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const submitted = onSave.mock.calls[0][0] as MonitorMutationInput;
    expect(submitted.target).toBe('https://nas.example.com:5002/health');
    expect(submitted.confirmTargetChange).toBe(true);
    expect('type' in submitted).toBe(false);
  });
});

describe('服务监控表单 · 非目标字段保存', () => {
  it('仅改名称不弹确认，提交不带 confirmTargetChange', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderForm({
      monitor: makeMonitor(),
      initialTarget: 'https://nas.example.com:5001/health',
      onSave,
    });
    const name = screen.getByTestId('field-monitor-name');
    await user.clear(name);
    await user.type(name, 'NAS 面板 2');
    await user.click(screen.getByTestId('action-save-monitor'));
    expect(screen.queryByTestId('dialog-target-confirm')).toBeNull();
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const submitted = onSave.mock.calls[0][0] as MonitorMutationInput;
    expect(submitted.confirmTargetChange).toBeUndefined();
    expect(submitted.name).toBe('NAS 面板 2');
    expect('target' in submitted).toBe(false);
    expect('type' in submitted).toBe(false);
  });
});

describe('服务监控表单 · 非目标字段保存（多字段）', () => {
  it('编辑仅改名称/分组/间隔等非目标字段：不弹确认，payload 不含 target/type', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderForm({
      monitor: makeMonitor(),
      initialTarget: 'https://nas.example.com:5001/health',
      onSave,
    });
    const target = screen.getByTestId('field-monitor-target');
    await waitFor(() => expect(target).toHaveValue('https://nas.example.com:5001/health'));
    await user.clear(screen.getByTestId('field-monitor-name'));
    await user.type(screen.getByTestId('field-monitor-name'), 'NAS 面板 2');
    await user.clear(screen.getByTestId('field-monitor-group'));
    await user.type(screen.getByTestId('field-monitor-group'), '新分组');
    await user.selectOptions(screen.getByTestId('field-monitor-interval'), '120');
    await user.click(screen.getByTestId('action-save-monitor'));
    expect(screen.queryByTestId('dialog-target-confirm')).toBeNull();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const submitted = onSave.mock.calls[0][0] as MonitorMutationInput;
    expect('target' in submitted).toBe(false);
    expect('type' in submitted).toBe(false);
    expect(submitted.confirmTargetChange).toBeUndefined();
    expect(submitted).toMatchObject({
      name: 'NAS 面板 2',
      group: '新分组',
      intervalSeconds: 120,
    });
  });
});

describe('服务监控表单 · 非目标字段保存（超时/通知）', () => {
  it('编辑仅改超时/重试/通知/启停：不弹确认，payload 不含 target/type', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderForm({
      monitor: makeMonitor(),
      initialTarget: 'https://nas.example.com:5001/health',
      onSave,
    });
    const target = screen.getByTestId('field-monitor-target');
    await waitFor(() => expect(target).toHaveValue('https://nas.example.com:5001/health'));
    const timeout = screen.getByTestId('field-monitor-timeout');
    await user.clear(timeout);
    await user.type(timeout, '20');
    const retries = screen.getByTestId('field-monitor-retries');
    await user.clear(retries);
    await user.type(retries, '4');
    await user.click(screen.getByLabelText('通知'));
    await user.click(screen.getByLabelText('启用'));
    await user.click(screen.getByTestId('action-save-monitor'));
    expect(screen.queryByTestId('dialog-target-confirm')).toBeNull();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const submitted = onSave.mock.calls[0][0] as MonitorMutationInput;
    expect('target' in submitted).toBe(false);
    expect('type' in submitted).toBe(false);
    expect(submitted).toMatchObject({
      timeoutSeconds: 20,
      retries: 4,
      notifyEnabled: false,
      enabled: false,
    });
  });
});

describe('服务监控表单 · 规范化等价目标', () => {
  it('规范化等价 HTTP 目标（大小写/默认端口/空白）不弹确认、不提交 target', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderForm({
      monitor: makeMonitor(),
      initialTarget: 'https://nas.example.com/health',
      onSave,
    });
    const target = screen.getByTestId('field-monitor-target');
    await waitFor(() => expect(target).toHaveValue('https://nas.example.com/health'));
    await user.clear(target);
    await user.type(target, '  HTTPS://NAS.EXAMPLE.COM:443/health  ');
    await user.click(screen.getByTestId('action-save-monitor'));
    expect(screen.queryByTestId('dialog-target-confirm')).toBeNull();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const submitted = onSave.mock.calls[0][0] as MonitorMutationInput;
    expect(submitted.confirmTargetChange).toBeUndefined();
    expect('target' in submitted).toBe(false);
    expect('type' in submitted).toBe(false);
  });
});

describe('服务监控表单 · 规范化等价 TCP/Ping 目标', () => {
  it('规范化等价 TCP 目标（主机大小写/空白）不弹确认、不提交 target', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderForm({
      monitor: makeMonitor({ type: 'tcp', targetSummary: 'db.example.com:3306' }),
      initialTarget: 'db.example.com:3306',
      onSave,
    });
    const target = screen.getByTestId('field-monitor-target');
    await waitFor(() => expect(target).toHaveValue('db.example.com:3306'));
    await user.clear(target);
    await user.type(target, '  DB.EXAMPLE.COM:3306  ');
    await user.click(screen.getByTestId('action-save-monitor'));
    expect(screen.queryByTestId('dialog-target-confirm')).toBeNull();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const submitted = onSave.mock.calls[0][0] as MonitorMutationInput;
    expect(submitted.confirmTargetChange).toBeUndefined();
    expect('target' in submitted).toBe(false);
    expect('type' in submitted).toBe(false);
  });

  it('规范化等价 Ping 目标（主机大小写/空白）不弹确认、不提交 target', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderForm({
      monitor: makeMonitor({ type: 'ping', targetSummary: 'nas.example.com' }),
      initialTarget: 'nas.example.com',
      onSave,
    });
    const target = screen.getByTestId('field-monitor-target');
    await waitFor(() => expect(target).toHaveValue('nas.example.com'));
    await user.clear(target);
    await user.type(target, '  NAS.EXAMPLE.COM  ');
    await user.click(screen.getByTestId('action-save-monitor'));
    expect(screen.queryByTestId('dialog-target-confirm')).toBeNull();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const submitted = onSave.mock.calls[0][0] as MonitorMutationInput;
    expect(submitted.confirmTargetChange).toBeUndefined();
    expect('target' in submitted).toBe(false);
    expect('type' in submitted).toBe(false);
  });
});

describe('服务监控表单 · 真实变化确认', () => {
  it('编辑切换类型弹确认，确认后提交 type/target 与 confirmTargetChange', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderForm({
      monitor: makeMonitor(),
      initialTarget: 'https://nas.example.com:5001/health',
      onSave,
    });
    await waitFor(() =>
      expect(screen.getByTestId('field-monitor-target')).toHaveValue(
        'https://nas.example.com:5001/health',
      ),
    );
    await user.click(screen.getByRole('radio', { name: /TCP/ }));
    await user.type(screen.getByTestId('field-monitor-target'), '192.0.2.7:8123');
    await user.click(screen.getByTestId('action-save-monitor'));
    expect(screen.getByTestId('dialog-target-confirm')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('action-confirm-target-change'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      type: 'tcp',
      target: '192.0.2.7:8123',
      confirmTargetChange: true,
    });
  });

  it('目标变更确认取消：不保存、保留输入', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderForm({
      monitor: makeMonitor(),
      initialTarget: 'https://nas.example.com:5001/health',
      onSave,
    });
    const target = screen.getByTestId('field-monitor-target');
    await waitFor(() => expect(target).toHaveValue('https://nas.example.com:5001/health'));
    await user.clear(target);
    await user.type(target, 'https://nas.example.com:5002/health');
    await user.click(screen.getByTestId('action-save-monitor'));
    const confirm = screen.getByTestId('dialog-target-confirm');
    expect(confirm).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByTestId('dialog-target-confirm')).toBeNull());
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByTestId('field-monitor-target')).toHaveValue(
      'https://nas.example.com:5002/health',
    );
  });
});

describe('服务监控表单 · 方法切换清空正文断言', () => {
  it('GET→HEAD 清空正文断言时显式提交空断言对象', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderForm({
      monitor: makeMonitor(),
      initialTarget: 'https://nas.example.com:5001/health',
      initialAssertions: { bodyContains: 'ok' },
      onSave,
    });
    await waitFor(() =>
      expect(screen.getByTestId('field-monitor-target')).toHaveValue(
        'https://nas.example.com:5001/health',
      ),
    );
    await user.selectOptions(screen.getByTestId('field-monitor-method'), 'HEAD');
    await user.click(screen.getByTestId('action-save-monitor'));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const submitted = onSave.mock.calls[0][0] as MonitorMutationInput;
    expect(submitted.method).toBe('HEAD');
    expect(submitted.assertions).toEqual({});
  });
});

describe('服务监控表单 · 上限与错误', () => {
  it('达到 50 项上限时表单顶部提示并禁用保存', () => {
    renderForm({ limitReached: true });
    expect(screen.getByTestId('monitor-form-limit')).toHaveTextContent('最多 50 个监控项');
    expect(screen.getByTestId('action-save-monitor')).toBeDisabled();
  });

  it('服务端 400 在表单顶部就地显示', async () => {
    const user = userEvent.setup();
    const { props } = renderForm({
      onSave: vi.fn().mockRejectedValue(new Error('最多 50 个监控项')),
    });
    await user.type(screen.getByTestId('field-monitor-name'), 'NAS 面板');
    await user.type(screen.getByTestId('field-monitor-target'), 'https://nas.example.com/health');
    await user.click(screen.getByTestId('action-save-monitor'));
    const alert = await screen.findByTestId('monitor-form-server-error');
    expect(alert).toHaveTextContent('最多 50 个监控项');
    expect(props.onSave).toHaveBeenCalledTimes(1);
  });

  it('读取完整目标中禁用保存并提示', () => {
    renderForm({ monitor: makeMonitor(), initialTarget: null, targetLoading: true });
    expect(screen.getByText('正在读取完整目标…')).toBeInTheDocument();
    expect(screen.getByTestId('action-save-monitor')).toBeDisabled();
  });

  it('目标读取失败显示可操作错误与重试', async () => {
    const user = userEvent.setup();
    const onRetryTarget = vi.fn();
    renderForm({
      monitor: makeMonitor(),
      initialTarget: null,
      targetError: 'secret.key 缺失',
      onRetryTarget,
    });
    expect(screen.getByRole('alert')).toHaveTextContent('无法读取完整目标：secret.key 缺失');
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetryTarget).toHaveBeenCalledTimes(1);
  });
});
