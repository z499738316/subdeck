import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { makeAuditLog, makeAuditPage } from './logs-fixtures';
import { AuditLogsTab } from './audit-logs-tab';

const apiMocks = vi.hoisted(() => ({ auditLogs: vi.fn(), auditExport: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.auditLogs.mockResolvedValue(makeAuditPage({ items: [makeAuditLog()] }));
  apiMocks.auditExport.mockResolvedValue({
    blob: new Blob(['fixture']),
    filename: 'subdeck-audit.csv',
  });
});

describe('操作日志 URL 与翻页', () => {
  it('从 URL 恢复范围、搜索与页码并请求对应参数', async () => {
    apiMocks.auditLogs.mockResolvedValue(
      makeAuditPage({ total: 120, page: 2, totalPages: 3, items: [makeAuditLog()] }),
    );
    renderWithProviders(<AuditLogsTab />, {
      route: '/logs?tab=audit&range=30d&auditQ=admin&page=2',
    });

    expect(await screen.findByTestId('audit-logs-table')).toBeInTheDocument();
    await waitFor(() =>
      expect(apiMocks.auditLogs).toHaveBeenCalledWith(
        expect.objectContaining({ range: '30d', q: 'admin', page: 2, pageSize: 50 }),
      ),
    );
    expect(screen.getByRole('searchbox', { name: '搜索操作日志' })).toHaveValue('admin');
    expect(screen.getByRole('button', { name: '30 天' })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText('共 120 条 · 第 2/3 页')).toBeInTheDocument();
  });

  it('翻页写入 page 参数并重新请求', async () => {
    const user = userEvent.setup();
    apiMocks.auditLogs.mockResolvedValue(
      makeAuditPage({ total: 120, page: 1, totalPages: 3, items: [makeAuditLog()] }),
    );
    renderWithProviders(<AuditLogsTab />, { route: '/logs?tab=audit' });

    await waitFor(() =>
      expect(apiMocks.auditLogs).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, range: '7d' }),
      ),
    );
    await screen.findByText(/共 120 条/);
    await user.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() =>
      expect(apiMocks.auditLogs).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })),
    );
  });
});

describe('操作日志导出', () => {
  it('使用当前范围与搜索词导出并触发下载', async () => {
    const user = userEvent.setup();
    const original = {
      create: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
      revoke: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
    };
    const createObjectURL = vi.fn(() => 'blob:audit');
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true });
    try {
      renderWithProviders(<AuditLogsTab />, { route: '/logs?tab=audit&range=30d&auditQ=admin' });
      await waitFor(() => expect(apiMocks.auditLogs).toHaveBeenCalled());
      await user.click(screen.getByRole('button', { name: '导出 CSV' }));
      await waitFor(() =>
        expect(apiMocks.auditExport).toHaveBeenCalledWith({ range: '30d', q: 'admin' }),
      );
      expect(createObjectURL).toHaveBeenCalled();
    } finally {
      if (original.create) Object.defineProperty(URL, 'createObjectURL', original.create);
      else delete (URL as { createObjectURL?: unknown }).createObjectURL;
      if (original.revoke) Object.defineProperty(URL, 'revokeObjectURL', original.revoke);
      else delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    }
  });
});

describe('操作日志详情', () => {
  it('详情抽屉只显示密钥状态，不泄露原文', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AuditLogsTab />, { route: '/logs?tab=audit' });
    expect((await screen.findAllByText('更新通知渠道')).length).toBeGreaterThan(0);

    const openButtons = await screen.findAllByRole('button', { name: '查看操作日志 #201' });
    await user.click(openButtons[0]);

    const sheet = await screen.findByTestId('sheet-audit-log');
    expect(within(sheet).getByText('字段变更')).toBeInTheDocument();
    const mask = within(sheet).getByText('已更新');
    expect(mask).toHaveAttribute('data-secret-mask', 'true');
    expect(sheet).not.toHaveTextContent('sk-plain-old');
    expect(sheet).not.toHaveTextContent('sk-plain-new');
    expect(within(sheet).getByText('旧渠道')).toBeInTheDocument();
    expect(within(sheet).getByText('新渠道')).toBeInTheDocument();
    expect(within(sheet).getByText('v2 → v3')).toBeInTheDocument();
  });

  it('旧版日志只显示摘要', async () => {
    const user = userEvent.setup();
    apiMocks.auditLogs.mockResolvedValue(
      makeAuditPage({
        items: [
          makeAuditLog({
            id: 202,
            action: 'resource.update',
            targetType: 'resource',
            targetName: '旧资源',
            detail: { summary: '旧版摘要内容' },
          }),
        ],
      }),
    );
    renderWithProviders(<AuditLogsTab />, { route: '/logs?tab=audit' });
    const openButtons = await screen.findAllByRole('button', { name: '查看操作日志 #202' });
    await user.click(openButtons[0]);

    const sheet = await screen.findByTestId('sheet-audit-log');
    expect(within(sheet).getByText('操作详情')).toBeInTheDocument();
    expect(within(sheet).getByText('旧版摘要内容')).toBeInTheDocument();
    expect(within(sheet).queryByText('字段变更')).not.toBeInTheDocument();
  });
});

describe('操作日志空状态与错误', () => {
  it('空列表和加载失败状态', async () => {
    apiMocks.auditLogs.mockResolvedValueOnce(makeAuditPage({ items: [], total: 0 }));
    const { unmount } = renderWithProviders(<AuditLogsTab />, { route: '/logs?tab=audit' });
    expect((await screen.findAllByText('当前筛选条件下没有操作记录。')).length).toBeGreaterThan(0);
    unmount();

    const user = userEvent.setup();
    apiMocks.auditLogs.mockRejectedValueOnce(new Error('审计接口不可用'));
    renderWithProviders(<AuditLogsTab />, { route: '/logs?tab=audit' });
    expect((await screen.findAllByText('审计接口不可用')).length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: /重试/ })[0]);
    await waitFor(() => expect(apiMocks.auditLogs).toHaveBeenCalledTimes(3));
    expect((await screen.findAllByText('更新通知渠道')).length).toBeGreaterThan(0);
  });
});
