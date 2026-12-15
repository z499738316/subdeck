import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import type {
  BackupAutoConfigResponse,
  BackupAutoConfigView,
  BackupAutoRunView,
  BackupAutoStatusResponse,
  BackupAutoStatusView,
} from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';
import { BackupAutoPanel } from './backup-panel';
import { BackupRecentRuns } from './backup-recent-runs';
import { BackupRestoreDialog } from './backup-restore-dialog';
import { BackupRunResult } from './backup-run-result';

const apiMocks = vi.hoisted(() => ({
  backupAutoConfig: vi.fn(),
  saveBackupAuto: vi.fn(),
  backupAutoStatus: vi.fn(),
  runBackupAuto: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

function makeConfig(
  overrides: Partial<BackupAutoConfigView> = {},
  passphrase: 'configured' | 'missing' | 'invalid' = 'missing',
): BackupAutoConfigResponse {
  return {
    data: {
      config: {
        autoEnabled: false,
        scheduleTime: '03:00',
        localDir: '',
        localRetention: 7,
        encryptionEnabled: false,
        remoteEnabled: false,
        remoteUrl: '',
        remoteRetention: 7,
        hasRemoteUsername: false,
        hasRemotePassword: false,
        ...overrides,
      },
      passphrase,
      serverTimezone: { name: 'Asia/Shanghai', offset: '+08:00' },
    },
  };
}

function makeStatus(overrides: Partial<BackupAutoStatusView> = {}): BackupAutoStatusResponse {
  return {
    data: {
      state: 'idle',
      nextRunAt: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      recentRuns: [],
      manualCooldownUntil: null,
      ...overrides,
    },
  };
}

function makeRun(overrides: Partial<BackupAutoRunView> = {}): BackupAutoRunView {
  return {
    startedAt: '2026-12-08T01:00:00.000Z',
    finishedAt: '2026-12-08T01:00:05.000Z',
    outcome: 'succeeded',
    stage: 'local',
    category: null,
    httpStatus: null,
    filename: 'subdeck-backup-20261208T010000Z.tar.gz',
    sizeBytes: 1024,
    durationMs: 5000,
    encrypted: false,
    remoteResult: 'not_configured',
    localFileExists: true,
    cleanupWarning: false,
    ...overrides,
  };
}

async function renderPanel() {
  renderWithProviders(<BackupAutoPanel />);
  await screen.findByTestId('backup-overview');
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.backupAutoConfig.mockResolvedValue(makeConfig());
  apiMocks.backupAutoStatus.mockResolvedValue(makeStatus());
  apiMocks.saveBackupAuto.mockResolvedValue(makeConfig());
  apiMocks.runBackupAuto.mockResolvedValue(makeStatus({ state: 'running_local' }));
});

it('自动备份面板备份范围说明与在线导出、恢复说明共用文案', async () => {
  await renderPanel();
  const note = screen.getByTestId('backup-scope-note');
  expect(note).toHaveTextContent(
    '包内包含 subdeck.db、secret.key、manifest.json 与 SHA256SUMS；不含 substore/ 与 victoriametrics/。',
  );
  expect(note).toHaveTextContent(
    '完整冷备与恢复步骤见部署文档「数据、备份与恢复」；恢复前先停止服务。',
  );
  expect(screen.queryByText('包内只有数据库、密钥与校验清单。')).toBeNull();
});

describe('自动备份面板 · 默认与口令状态', () => {
  it('默认关闭、未配置、未加密警告常驻，口令未配置时加密开关禁用', async () => {
    await renderPanel();
    expect(await screen.findByText('空闲')).toBeInTheDocument();
    const overview = screen.getByTestId('backup-overview');
    expect(within(overview).getByText('尚无记录')).toBeInTheDocument();
    expect(within(overview).getByText('自动备份关闭')).toBeInTheDocument();
    expect(within(overview).getByText('未配置')).toBeInTheDocument();
    expect(screen.getByTestId('backup-passphrase-status')).toHaveTextContent('未配置');
    expect(screen.getByTestId('field-backup-encryption-enabled')).toBeDisabled();
    expect(screen.getByText('配置 BACKUP_PASSPHRASE 后可开启加密。')).toBeInTheDocument();
    expect(
      screen.getByText('未加密包包含 secret.key 与密码哈希；泄露即可解密全部凭据。'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('field-backup-auto-enabled')).not.toBeChecked();
    expect(screen.getByText('备份通知默认不发送；在「通知」分区订阅。')).toBeInTheDocument();
  });
  it('下次执行按服务器时区显示，上次成功与失败同时展示', async () => {
    apiMocks.backupAutoConfig.mockResolvedValue(makeConfig({ autoEnabled: true }));
    apiMocks.backupAutoStatus.mockResolvedValue(
      makeStatus({
        nextRunAt: '2026-12-08T19:00:00.000Z',
        lastSuccessAt: '2026-12-07T19:00:00.000Z',
        lastFailureAt: '2026-12-08T01:00:00.000Z',
      }),
    );
    await renderPanel();
    expect(await screen.findByText('2026-12-09 03:00')).toBeInTheDocument();
    expect(screen.getAllByText('Asia/Shanghai (UTC+08:00)').length).toBeGreaterThan(0);
    const overview = screen.getByTestId('backup-overview');
    expect(within(overview).getByText(/成功：/)).toBeInTheDocument();
    expect(within(overview).getByText(/失败：/)).toBeInTheDocument();
  });

  it('口令已配置可开启加密；不满足要求时显示强度提示并禁用', async () => {
    apiMocks.backupAutoConfig.mockResolvedValue(makeConfig({}, 'configured'));
    const first = renderWithProviders(<BackupAutoPanel />);
    expect(await screen.findByTestId('backup-passphrase-status')).toHaveTextContent('已配置');
    expect(screen.getByTestId('field-backup-encryption-enabled')).toBeEnabled();
    first.unmount();

    apiMocks.backupAutoConfig.mockResolvedValue(makeConfig({}, 'invalid'));
    renderWithProviders(<BackupAutoPanel />);
    expect(await screen.findByTestId('backup-passphrase-status')).toHaveTextContent('不满足要求');
    expect(screen.getByText('需 12–128 个字符，不含控制字符。')).toBeInTheDocument();
    expect(screen.getByTestId('field-backup-encryption-enabled')).toBeDisabled();
  });

  it('加密开启但口令不可用：开关仍可关闭并显示警示', async () => {
    apiMocks.backupAutoConfig.mockResolvedValue(makeConfig({ encryptionEnabled: true }, 'missing'));
    await renderPanel();
    expect(screen.getByTestId('field-backup-encryption-enabled')).toBeEnabled();
    expect(
      screen.getByText('加密口令不可用：下一次备份会失败，不会降级为未加密。'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('backup-overview')).getByText('口令不可用'),
    ).toBeInTheDocument();
  });
});

describe('自动备份面板 · 读取失败', () => {
  it('备份状态读取失败仍可用表单', async () => {
    apiMocks.backupAutoStatus.mockRejectedValue(
      new ApiError({ message: '服务暂时不可用', status: 500 }),
    );
    await renderPanel();
    expect(await screen.findByText('备份状态读取失败')).toBeInTheDocument();
    const overview = screen.getByTestId('backup-overview');
    expect(within(overview).getAllByText('—').length).toBeGreaterThan(0);
    expect(screen.getByTestId('field-backup-auto-enabled')).toBeEnabled();
    expect(screen.getByTestId('backup-status-error')).toBeInTheDocument();
  });

  it('备份配置读取失败显示 ErrorState 并可重试', async () => {
    apiMocks.backupAutoConfig.mockRejectedValueOnce(
      new ApiError({ message: '服务暂时不可用', status: 500 }),
    );
    renderWithProviders(<BackupAutoPanel />);
    expect(await screen.findByText('备份配置读取失败')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('action-retry-backup-config'));
    expect(await screen.findByTestId('backup-overview')).toBeInTheDocument();
    expect(apiMocks.backupAutoConfig).toHaveBeenCalledTimes(2);
  });
});

describe('自动备份面板 · 保存校验与字段错误', () => {
  it('执行时间格式不合法时阻止保存', async () => {
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('field-backup-auto-enabled'));
    fireEvent.change(screen.getByTestId('field-backup-schedule-time'), {
      target: { value: '25:00' },
    });
    await user.click(screen.getByTestId('action-backup-save'));
    expect(await screen.findAllByText('执行时间需为 00:00–23:59。')).not.toHaveLength(0);
    expect(apiMocks.saveBackupAuto).not.toHaveBeenCalled();
  });

  it('本地与远程保留份数不在 1–30 时阻止保存', async () => {
    const user = userEvent.setup();
    await renderPanel();
    const retention = screen.getByTestId('field-backup-local-retention');
    await user.clear(retention);
    await user.type(retention, '31');
    await user.click(screen.getByTestId('action-backup-save'));
    expect(await screen.findAllByText('本地保留份数需为 1–30 的整数。')).not.toHaveLength(0);

    await user.click(screen.getByTestId('field-backup-remote-enabled'));
    const remoteRetention = screen.getByTestId('field-backup-remote-retention');
    await user.clear(remoteRetention);
    await user.type(remoteRetention, '0');
    await user.click(screen.getByTestId('action-backup-save'));
    expect(await screen.findAllByText('远程保留份数需为 1–30 的整数。')).not.toHaveLength(0);
    expect(apiMocks.saveBackupAuto).not.toHaveBeenCalled();
  });
});

describe('自动备份面板 · WebDAV 校验', () => {
  it('WebDAV 地址必须为无凭据、无查询参数的 HTTPS 地址', async () => {
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('field-backup-remote-enabled'));
    const url = screen.getByTestId('field-backup-remote-url');
    await user.type(url, 'http://example.com/dav');
    await user.click(screen.getByTestId('action-backup-save'));
    expect(await screen.findAllByText('地址需以 https:// 开头。')).not.toHaveLength(0);

    await user.clear(url);
    await user.type(url, 'https://user:pass@example.com/dav');
    await user.click(screen.getByTestId('action-backup-save'));
    expect(await screen.findAllByText('地址不能包含用户名或密码。')).not.toHaveLength(0);

    await user.clear(url);
    await user.type(url, 'https://example.com/dav?x=1');
    await user.click(screen.getByTestId('action-backup-save'));
    expect(await screen.findAllByText('地址不能带查询参数或片段。')).not.toHaveLength(0);
    expect(apiMocks.saveBackupAuto).not.toHaveBeenCalled();
  });

  it('首次开启异地副本时远程保留默认与已保存的本地保留对齐', async () => {
    apiMocks.backupAutoConfig.mockResolvedValue(
      makeConfig({ localRetention: 5, remoteRetention: 7 }),
    );
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('field-backup-remote-enabled'));
    expect(screen.getByTestId('field-backup-remote-retention')).toHaveValue('5');
  });

  it('开启异地副本但无已保存用户名时要求填写用户名', async () => {
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('field-backup-remote-enabled'));
    await user.type(screen.getByTestId('field-backup-remote-url'), 'https://example.com/dav/');
    await user.click(screen.getByTestId('action-backup-save'));
    expect(await screen.findAllByText('开启异地副本需填写用户名。')).not.toHaveLength(0);
    expect(apiMocks.saveBackupAuto).not.toHaveBeenCalled();
  });

  it('开启异地副本时清除凭据但未填新用户名会阻止保存', async () => {
    apiMocks.backupAutoConfig.mockResolvedValue(
      makeConfig({
        remoteEnabled: true,
        hasRemoteUsername: true,
        hasRemotePassword: true,
        remoteUrl: 'https://example.com/dav/',
      }),
    );
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('action-backup-clear-credentials'));
    await user.click(screen.getByTestId('action-backup-save'));
    expect(await screen.findAllByText('开启异地副本需填写用户名。')).not.toHaveLength(0);
    expect(apiMocks.saveBackupAuto).not.toHaveBeenCalled();
  });
});

describe('自动备份面板 · 保存结果', () => {
  it('保存 422 的 fieldErrors 映射到字段且保留输入', async () => {
    const user = userEvent.setup();
    apiMocks.saveBackupAuto.mockRejectedValue(
      new ApiError({
        message: '请求参数校验未通过',
        status: 422,
        fieldErrors: [{ path: 'body.localRetention', message: '本地保留份数需为 1–30 的整数。' }],
      }),
    );
    await renderPanel();
    const retention = screen.getByTestId('field-backup-local-retention');
    await user.clear(retention);
    await user.type(retention, '8');
    await user.click(screen.getByTestId('action-backup-save'));
    expect(await screen.findAllByText('本地保留份数需为 1–30 的整数。')).not.toHaveLength(0);
    expect(retention).toHaveValue('8');
  });

  it('无变化时只提示配置未变化且不发请求', async () => {
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('action-backup-save'));
    expect(toastMocks.info).toHaveBeenCalledWith('配置未变化');
    expect(apiMocks.saveBackupAuto).not.toHaveBeenCalled();
  });

  it('保存成功提交 PUT 语义的请求体并提示保存成功', async () => {
    const user = userEvent.setup();
    apiMocks.saveBackupAuto.mockResolvedValue(makeConfig({ localRetention: 8 }));
    await renderPanel();
    const retention = screen.getByTestId('field-backup-local-retention');
    await user.clear(retention);
    await user.type(retention, '8');
    await user.click(screen.getByTestId('action-backup-save'));
    await waitFor(() => expect(apiMocks.saveBackupAuto).toHaveBeenCalledTimes(1));
    const body = apiMocks.saveBackupAuto.mock.calls[0][0];
    expect(body).toMatchObject({
      localRetention: 8,
      scheduleTime: '03:00',
      localDir: '',
      remoteEnabled: false,
      remoteUrl: '',
    });
    expect(body).not.toHaveProperty('remoteUsername');
    expect(body).not.toHaveProperty('remotePassword');
    expect(await screen.findByText('保存成功')).toBeInTheDocument();
    expect(toastMocks.success).toHaveBeenCalledWith('保存成功');
  });
});

describe('自动备份面板 · 危险变更确认', () => {
  it('开启自动备份需确认，取消不保存且焦点回到保存按钮', async () => {
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('field-backup-auto-enabled'));
    await user.click(screen.getByTestId('action-backup-save'));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('开启自动备份？')).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '取消' })).toHaveFocus());
    expect(within(dialog).getByRole('button', { name: '确认保存' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(apiMocks.saveBackupAuto).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('action-backup-save')).toHaveFocus());
  });

  it('关闭加密使用 danger 确认，取消不保存', async () => {
    apiMocks.backupAutoConfig.mockResolvedValue(
      makeConfig({ encryptionEnabled: true }, 'configured'),
    );
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('field-backup-encryption-enabled'));
    await user.click(screen.getByTestId('action-backup-save'));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('关闭备份加密？')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(apiMocks.saveBackupAuto).not.toHaveBeenCalled();
  });
});

describe('自动备份面板 · 清除凭据', () => {
  it('清除远程凭据需确认，取消不保存', async () => {
    apiMocks.backupAutoConfig.mockResolvedValue(
      makeConfig({ hasRemoteUsername: true, hasRemotePassword: true }),
    );
    const user = userEvent.setup();
    await renderPanel();
    const clear = screen.getByTestId('action-backup-clear-credentials');
    await user.click(clear);
    expect(clear).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByTestId('action-backup-save'));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('清除远程凭据？')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(apiMocks.saveBackupAuto).not.toHaveBeenCalled();
  });

  it('确认清除凭据后提交 clearRemoteCredentials', async () => {
    apiMocks.backupAutoConfig.mockResolvedValue(
      makeConfig({ hasRemoteUsername: true, hasRemotePassword: true }),
    );
    apiMocks.saveBackupAuto.mockResolvedValue(
      makeConfig({ hasRemoteUsername: false, hasRemotePassword: false }),
    );
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('action-backup-clear-credentials'));
    await user.click(screen.getByTestId('action-backup-save'));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '确认保存' }));
    await waitFor(() => expect(apiMocks.saveBackupAuto).toHaveBeenCalledTimes(1));
    const body = apiMocks.saveBackupAuto.mock.calls[0][0];
    expect(body).toMatchObject({ clearRemoteCredentials: true });
    expect(body).not.toHaveProperty('remoteUsername');
    expect(body).not.toHaveProperty('remotePassword');
  });
});

describe('自动备份面板 · 立即备份与状态', () => {
  it('表单脏时禁用立即备份并给出提示', async () => {
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('field-backup-auto-enabled'));
    expect(screen.getByTestId('action-backup-run')).toBeDisabled();
    expect(screen.getByText('有未保存的修改；先保存再立即备份。')).toBeInTheDocument();
  });

  it('运行中禁用立即备份并显示备份中', async () => {
    apiMocks.backupAutoStatus.mockResolvedValue(makeStatus({ state: 'running_local' }));
    await renderPanel();
    expect(await screen.findByTestId('backup-status-chip')).toHaveTextContent('备份中');
    expect(screen.getByTestId('action-backup-run')).toBeDisabled();
    expect(screen.getByTestId('action-backup-run')).toHaveTextContent('备份中…');
  });

  it('409 显示固定文案并重取状态', async () => {
    apiMocks.runBackupAuto.mockRejectedValue(
      new ApiError({ message: '已有备份在进行中，请等待本次完成。', status: 409 }),
    );
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('action-backup-run'));
    expect(await screen.findByText('已有备份在进行中，请等待本次完成。')).toBeInTheDocument();
    expect(apiMocks.backupAutoStatus.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('429 显示限流文案并按 Retry-After 冷却禁用按钮', async () => {
    apiMocks.runBackupAuto.mockRejectedValue(
      new ApiError({ message: '请求过于频繁', status: 429, retryAfterSeconds: 30 }),
    );
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('action-backup-run'));
    expect(await screen.findByText('10 分钟内最多手动备份 3 次，请稍后重试。')).toBeInTheDocument();
    expect(screen.getByTestId('action-backup-run')).toBeDisabled();
  });

  it('关闭远程时清空临时用户名与密码输入', async () => {
    const user = userEvent.setup();
    await renderPanel();
    const remote = screen.getByTestId('field-backup-remote-enabled');
    await user.click(remote);
    await user.type(screen.getByTestId('field-backup-remote-username'), 'backup-user');
    await user.type(screen.getByTestId('field-backup-remote-password'), 'backup-pass');
    await user.click(remote);
    await user.click(remote);
    expect(screen.getByTestId('field-backup-remote-username')).toHaveValue('');
    expect(screen.getByTestId('field-backup-remote-password')).toHaveValue('');
  });
});

describe('备份运行结果块', () => {
  it('成功时显示 role=status、文件名与大小、上传状态与清理警告', () => {
    render(
      <BackupRunResult
        feedback={{
          kind: 'run',
          run: makeRun({
            filename: '/var/backups/subdeck-backup-20261208T010000Z.tar.gz',
            remoteResult: 'uploaded',
            cleanupWarning: true,
          }),
        }}
      />,
    );
    const block = screen.getByRole('status');
    expect(block).toHaveTextContent('备份成功');
    expect(block).toHaveTextContent('subdeck-backup-20261208T010000Z.tar.gz');
    expect(block).toHaveTextContent('1.0 KB');
    expect(block).toHaveTextContent('上传成功');
    expect(block).toHaveTextContent('清理未完成：超出份数的旧包仍在，下次运行重试。');
    expect(block).not.toHaveTextContent('/var/backups');
  });

  it('本地失败显示阶段与类别', () => {
    render(
      <BackupRunResult
        feedback={{
          kind: 'run',
          run: makeRun({
            outcome: 'failed',
            stage: 'local',
            category: 'disk_full',
            localFileExists: false,
          }),
        }}
      />,
    );
    const block = screen.getByRole('alert');
    expect(block).toHaveTextContent('备份失败');
    expect(block).toHaveTextContent('阶段：本地备份');
    expect(block).toHaveTextContent('磁盘空间不足');
    expect(block).toHaveTextContent('本地包未生成。');
  });

  it('加密失败显示未生成半成品', () => {
    render(
      <BackupRunResult
        feedback={{
          kind: 'run',
          run: makeRun({ outcome: 'failed', stage: 'encrypt', category: 'passphrase_missing' }),
        }}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('未生成半成品。');
    expect(screen.getByRole('alert')).toHaveTextContent('加密口令未配置');
  });
});

describe('备份运行结果块 · 上传失败与固定文案', () => {
  it('上传失败显示本地包保留与 HTTP 状态', () => {
    render(
      <BackupRunResult
        feedback={{
          kind: 'run',
          run: makeRun({
            outcome: 'failed',
            stage: 'remote',
            category: 'auth',
            httpStatus: 401,
            remoteResult: 'failed',
            localFileExists: true,
          }),
        }}
      />,
    );
    const block = screen.getByRole('alert');
    expect(block).toHaveTextContent('本地备份成功，上传失败');
    expect(block).toHaveTextContent('上传失败：认证失败（HTTP 401）');
    expect(block).toHaveTextContent('本地包保留；下次运行生成新包，不补传旧包。');
  });

  it('中断、409 与 429 使用固定文案', () => {
    const { unmount } = render(
      <BackupRunResult
        feedback={{
          kind: 'run',
          run: makeRun({ outcome: 'interrupted', category: 'interrupted' }),
        }}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('上次运行中断');
    expect(screen.getByRole('alert')).toHaveTextContent(
      '未生成半成品；临时文件会在下次运行前清理。',
    );
    unmount();

    const conflict = render(<BackupRunResult feedback={{ kind: 'conflict' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('已有备份在进行中，请等待本次完成。');
    conflict.unmount();

    render(<BackupRunResult feedback={{ kind: 'rate_limited' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('10 分钟内最多手动备份 3 次，请稍后重试。');
  });
});

describe('最近备份记录', () => {
  it('空记录显示空态', () => {
    render(<BackupRecentRuns runs={[]} pending={false} error={false} />);
    expect(screen.getByText('尚无备份记录')).toBeInTheDocument();
    expect(screen.getByText('开启自动备份或点「立即备份」生成第一份。')).toBeInTheDocument();
  });

  it('只显示 basename，且没有下载、删除或恢复入口', () => {
    render(
      <BackupRecentRuns
        runs={[
          makeRun({
            outcome: 'failed',
            stage: 'remote',
            category: 'auth',
            httpStatus: 401,
            remoteResult: 'failed',
            filename: '/var/backups/subdeck-20261208T010000Z.tar.gz',
          }),
        ]}
        pending={false}
        error={false}
      />,
    );
    const section = screen.getByTestId('backup-recent-runs');
    expect(within(section).getByText('subdeck-20261208T010000Z.tar.gz')).toBeInTheDocument();
    expect(within(section).queryByText('/var/backups/subdeck-20261208T010000Z.tar.gz')).toBeNull();
    expect(within(section).getByText('本地包保留')).toBeInTheDocument();
    expect(within(section).getByText('认证失败（HTTP 401）')).toBeInTheDocument();
    expect(within(section).queryByRole('button')).toBeNull();
    expect(within(section).queryByRole('link')).toBeNull();
    expect(section).not.toHaveTextContent('下载');
    expect(section).not.toHaveTextContent('删除');
    expect(section).not.toHaveTextContent('恢复');
  });

  it('状态不可用时提示重试状态读取', () => {
    render(<BackupRecentRuns pending={false} error />);
    expect(screen.getByText('备份记录不可用；重试状态读取后显示。')).toBeInTheDocument();
  });
});

describe('远程凭据展示与敏感信息', () => {
  it('保存过的用户名/密码只显示固定圆点 placeholder，不回显明文', async () => {
    apiMocks.backupAutoConfig.mockResolvedValue(
      makeConfig({
        remoteEnabled: true,
        hasRemoteUsername: true,
        hasRemotePassword: true,
      }),
    );
    const { container } = renderWithProviders(<BackupAutoPanel />);
    const username = await screen.findByTestId('field-backup-remote-username');
    const password = screen.getByTestId('field-backup-remote-password');
    expect(username).toHaveValue('');
    expect(password).toHaveValue('');
    expect(username).toHaveAttribute('placeholder', '保存过 ••••••••，留空保持不变。');
    expect(password).toHaveAttribute('placeholder', '保存过 ••••••••，留空保持不变。');
    expect(password).toHaveAttribute('type', 'password');
    expect(container.querySelector('input[name="backupPassphrase"]')).toBeNull();
    expect(screen.queryByLabelText('BACKUP_PASSPHRASE')).toBeNull();
    expect(screen.queryByText(/S3/)).toBeNull();
    expect(screen.queryByText(/测试连接/)).toBeNull();
  });

  it('远程字段展示 HTTPS/内网与旧文件说明', async () => {
    const user = userEvent.setup();
    await renderPanel();
    await user.click(screen.getByTestId('field-backup-remote-enabled'));
    expect(screen.getByText('内网、环回与元数据地址会被拒绝。')).toBeInTheDocument();
    expect(screen.getByText('关闭或修改地址不会删除旧目录中的备份。')).toBeInTheDocument();
    expect(screen.getByText('保存后用「立即备份」验证连接。')).toBeInTheDocument();
    expect(screen.queryByText(/测试连接/)).toBeNull();
  });
});

describe('恢复说明', () => {
  it('只读步骤包含离线解密与恢复命令，不提供管理端恢复', () => {
    render(<BackupRestoreDialog open onOpenChange={() => undefined} />);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('恢复说明')).toBeInTheDocument();
    expect(within(dialog).getByText('管理端不提供恢复或解密下载。')).toBeInTheDocument();
    expect(within(dialog).getByText(/离线解密 CLI/)).toBeInTheDocument();
    expect(within(dialog).getByText(/不接受命令行参数/)).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'node dist/scripts/db-restore.js --backup <绝对路径/备份目录> --data-dir <绝对路径/DATA_DIR> --force',
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'node dist/scripts/backup-decrypt.js <绝对路径/备份包.tar.gz.enc> <绝对路径/新建空目录>',
      ),
    ).toBeInTheDocument();
    expect(dialog.textContent).not.toContain('db-restore.mjs');
    expect(
      within(dialog).getByText(
        '包内包含 subdeck.db、secret.key、manifest.json 与 SHA256SUMS；不含 substore/ 与 victoriametrics/。',
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        '完整冷备与恢复步骤见部署文档「数据、备份与恢复」；恢复前先停止服务。',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('完整冷备')).toBeInTheDocument();
    expect(within(dialog).getByText(/停止服务后复制整个数据目录/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/上传备份包/)).toBeNull();
  });
});
