import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigationType } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import { ApiError } from '@/lib/errors';
import { makeAuditLog, makeAuditPage } from './logs-fixtures';
import { AuditLogsTab } from './audit-logs-tab';

const apiMocks = vi.hoisted(() => ({ auditLogs: vi.fn(), auditExport: vi.fn() }));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  dismissAll: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.auditLogs.mockResolvedValue(makeAuditPage({ items: [makeAuditLog()] }));
  apiMocks.auditExport.mockResolvedValue({
    blob: new Blob(['fixture']),
    filename: 'subdeck-audit.csv',
  });
});

function stubDownload() {
  const original = {
    create: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
    revoke: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
  };
  const createObjectURL = vi.fn(() => 'blob:audit');
  const revokeObjectURL = vi.fn();
  const downloaded: Array<{ href: string; download: string }> = [];
  Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
  Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloaded.push({ href: this.href, download: this.download });
  });
  return {
    createObjectURL,
    revokeObjectURL,
    downloaded,
    restore() {
      clickSpy.mockRestore();
      if (original.create) Object.defineProperty(URL, 'createObjectURL', original.create);
      else delete (URL as { createObjectURL?: unknown }).createObjectURL;
      if (original.revoke) Object.defineProperty(URL, 'revokeObjectURL', original.revoke);
      else delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    },
  };
}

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

describe('操作日志导出：当前范围与搜索词', () => {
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

describe('操作日志导出：截断提示', () => {
  it('截断时下载前 10,000 行并 toast.warn，不弹成功提示', async () => {
    const user = userEvent.setup();
    const stub = stubDownload();
    try {
      apiMocks.auditExport.mockResolvedValue({
        blob: new Blob(['fixture']),
        filename: 'subdeck-audit-20261216.csv',
        meta: { rows: 10000, truncated: true },
      });
      renderWithProviders(<AuditLogsTab />, { route: '/logs?tab=audit&range=30d' });
      await waitFor(() => expect(apiMocks.auditLogs).toHaveBeenCalled());
      await user.click(screen.getByRole('button', { name: '导出 CSV' }));
      await waitFor(() =>
        expect(toastMocks.warn).toHaveBeenCalledWith(
          '导出达到 10,000 行上限，文件只含前 10,000 行',
        ),
      );
      expect(stub.createObjectURL).toHaveBeenCalled();
      expect(stub.revokeObjectURL).toHaveBeenCalledWith('blob:audit');
      expect(stub.downloaded).toEqual([
        expect.objectContaining({ href: 'blob:audit', download: 'subdeck-audit-20261216.csv' }),
      ]);
      expect(toastMocks.success).not.toHaveBeenCalled();
      expect(toastMocks.error).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '导出 CSV' })).toBeEnabled();
    } finally {
      stub.restore();
    }
  });
});

describe('操作日志导出：未截断', () => {
  it('未截断或 meta 缺失时不误报截断警告，也不弹成功提示', async () => {
    const user = userEvent.setup();
    const stub = stubDownload();
    try {
      apiMocks.auditExport.mockResolvedValueOnce({
        blob: new Blob(['fixture']),
        filename: 'subdeck-audit.csv',
        meta: { rows: 3, truncated: false },
      });
      const { unmount } = renderWithProviders(<AuditLogsTab />, { route: '/logs?tab=audit' });
      await waitFor(() => expect(apiMocks.auditLogs).toHaveBeenCalled());
      await user.click(screen.getByRole('button', { name: '导出 CSV' }));
      await waitFor(() => expect(stub.createObjectURL).toHaveBeenCalledTimes(1));
      expect(toastMocks.warn).not.toHaveBeenCalled();
      expect(toastMocks.success).not.toHaveBeenCalled();
      expect(toastMocks.error).not.toHaveBeenCalled();
      unmount();

      apiMocks.auditExport.mockResolvedValueOnce({
        blob: new Blob(['fixture']),
        filename: 'subdeck-audit.csv',
      });
      renderWithProviders(<AuditLogsTab />, { route: '/logs?tab=audit' });
      await waitFor(() => expect(apiMocks.auditLogs).toHaveBeenCalled());
      await user.click(screen.getByRole('button', { name: '导出 CSV' }));
      await waitFor(() => expect(stub.createObjectURL).toHaveBeenCalledTimes(2));
      expect(toastMocks.warn).not.toHaveBeenCalled();
      expect(toastMocks.success).not.toHaveBeenCalled();
      expect(toastMocks.error).not.toHaveBeenCalled();
    } finally {
      stub.restore();
    }
  });
});

describe('操作日志导出：失败错误映射', () => {
  it('失败显示错误并恢复按钮；429 与超时文案按口径映射', async () => {
    const user = userEvent.setup();
    const stub = stubDownload();
    try {
      apiMocks.auditExport.mockRejectedValueOnce(
        new ApiError({
          status: 429,
          message: '请求过于频繁',
          code: 'rate_limited',
          retryAfterSeconds: 12,
        }),
      );
      const { unmount } = renderWithProviders(<AuditLogsTab />, { route: '/logs?tab=audit' });
      await waitFor(() => expect(apiMocks.auditLogs).toHaveBeenCalled());
      await user.click(screen.getByRole('button', { name: '导出 CSV' }));
      await waitFor(() =>
        expect(toastMocks.error).toHaveBeenCalledWith('导出过于频繁，请 12 秒后再试'),
      );
      expect(stub.createObjectURL).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '导出 CSV' })).toBeEnabled();
      unmount();

      toastMocks.error.mockClear();
      apiMocks.auditExport.mockRejectedValueOnce(
        new ApiError({ status: 429, message: '请求过于频繁', code: 'rate_limited' }),
      );
      renderWithProviders(<AuditLogsTab />, { route: '/logs?tab=audit' });
      await waitFor(() => expect(apiMocks.auditLogs).toHaveBeenCalled());
      await user.click(screen.getByRole('button', { name: '导出 CSV' }));
      await waitFor(() =>
        expect(toastMocks.error).toHaveBeenCalledWith('导出过于频繁，请 60 秒后再试'),
      );

      toastMocks.error.mockClear();
      apiMocks.auditExport.mockRejectedValueOnce(
        new ApiError({ status: 408, message: '请求超时，请稍后重试', code: 'timeout' }),
      );
      await user.click(screen.getByRole('button', { name: '导出 CSV' }));
      await waitFor(() => expect(toastMocks.error).toHaveBeenCalledWith('请求超时，请稍后重试'));

      toastMocks.error.mockClear();
      apiMocks.auditExport.mockRejectedValueOnce(
        new ApiError({ status: 500, message: '服务暂时不可用', code: 'server_error' }),
      );
      await user.click(screen.getByRole('button', { name: '导出 CSV' }));
      await waitFor(() => expect(toastMocks.error).toHaveBeenCalledWith('服务暂时不可用'));
      expect(stub.createObjectURL).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '导出 CSV' })).toBeEnabled();
    } finally {
      stub.restore();
    }
  });
});

describe('操作日志导出：导出中状态', () => {
  it('导出中禁用、带 spinner/aria-busy 且可访问名保持，完成后恢复', async () => {
    const user = userEvent.setup();
    const stub = stubDownload();
    try {
      let resolveExport!: (value: {
        blob: Blob;
        filename: string;
        meta?: { rows: number; truncated: boolean };
      }) => void;
      apiMocks.auditExport.mockReturnValue(
        new Promise((resolve) => {
          resolveExport = resolve;
        }),
      );
      renderWithProviders(<AuditLogsTab />, { route: '/logs?tab=audit' });
      await waitFor(() => expect(apiMocks.auditLogs).toHaveBeenCalled());
      const button = screen.getByRole('button', { name: '导出 CSV' });
      expect(button).toHaveAttribute('data-testid', 'audit-export-csv');
      expect(button).not.toHaveClass('hidden', 'max-lg:hidden');
      expect(button).not.toHaveAttribute('hidden');
      await user.click(button);
      await waitFor(() => expect(apiMocks.auditExport).toHaveBeenCalledTimes(1));
      const busy = screen.getByRole('button', { name: '导出 CSV' });
      expect(busy).toBeDisabled();
      expect(busy).toHaveAttribute('aria-busy', 'true');
      expect(busy).toHaveTextContent('导出中');
      expect(busy.querySelector('svg')).not.toBeNull();
      await user.click(busy);
      expect(apiMocks.auditExport).toHaveBeenCalledTimes(1);
      resolveExport({
        blob: new Blob(['fixture']),
        filename: 'subdeck-audit.csv',
        meta: { rows: 10000, truncated: true },
      });
      await waitFor(() =>
        expect(toastMocks.warn).toHaveBeenCalledWith(
          '导出达到 10,000 行上限，文件只含前 10,000 行',
        ),
      );
      const restored = screen.getByRole('button', { name: '导出 CSV' });
      expect(restored).toBeEnabled();
      expect(restored).not.toHaveAttribute('aria-busy');
      expect(restored).toHaveTextContent('导出 CSV');
    } finally {
      stub.restore();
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

function LocationProbe() {
  const location = useLocation();
  const navigationType = useNavigationType();
  return (
    <div>
      <output data-testid="location">{location.search}</output>
      <output data-testid="nav-type">{navigationType}</output>
    </div>
  );
}

function renderAuditProbe(route: string) {
  return renderWithProviders(
    <>
      <LocationProbe />
      <AuditLogsTab />
    </>,
    { route },
  );
}

describe('F12 操作日志范围规范化', () => {
  it('直接带非法 range 回退 7d、replace 清理并保留筛选与 q', async () => {
    renderAuditProbe('/logs?tab=audit&range=bad&auditQ=admin&page=2&sampleRange=6h');

    await waitFor(() =>
      expect(apiMocks.auditLogs).toHaveBeenCalledWith(
        expect.objectContaining({ range: '7d', q: 'admin', page: 1, pageSize: 50 }),
      ),
    );
    expect(apiMocks.auditLogs).not.toHaveBeenCalledWith(expect.objectContaining({ range: 'bad' }));
    expect(screen.getByRole('button', { name: '7 天' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => {
      const search = screen.getByTestId('location').textContent || '';
      expect(search).not.toContain('range=');
      expect(search).not.toContain('page=');
      expect(search).toContain('auditQ=admin');
      expect(search).toContain('sampleRange=6h');
    });
    expect(toastMocks.info).toHaveBeenCalledTimes(1);
    expect(toastMocks.info).toHaveBeenCalledWith('该页签不支持原时间范围', '使用默认范围：7 天');
    expect(screen.getByTestId('nav-type').textContent).toBe('REPLACE');
  });

  it('合法 range=all 保留且不提示', async () => {
    renderAuditProbe('/logs?tab=audit&range=all&auditQ=admin');

    await waitFor(() =>
      expect(apiMocks.auditLogs).toHaveBeenCalledWith(expect.objectContaining({ range: 'all' })),
    );
    expect(screen.getByTestId('location').textContent).toContain('range=all');
    expect(screen.getByRole('button', { name: '全部时间' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(toastMocks.info).not.toHaveBeenCalled();
  });
});
