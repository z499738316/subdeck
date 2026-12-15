import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/utils';
import { BackupPanel } from './backup-panel';

const apiMocks = vi.hoisted(() => ({ backupExport: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.backupExport.mockResolvedValue({
    blob: new Blob(['fixture']),
    filename: 'subdeck-backup.tar.gz',
  });
});

describe('数据备份下载', () => {
  it('必须勾选“已了解包含密钥”后才允许下载', async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.fn(() => 'blob:backup');
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true });
    renderWithProviders(<BackupPanel />);

    await user.click(screen.getByTestId('backup-download'));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/secret\.key/)).toBeInTheDocument();
    expect(within(dialog).getByText('我了解备份包含密钥，会妥善保管')).toBeInTheDocument();
    expect(screen.getByTestId('backup-scope-note')).toHaveTextContent(
      '包内包含 subdeck.db、secret.key、manifest.json 与 SHA256SUMS；不含 substore/ 与 victoriametrics/。',
    );
    expect(screen.getByTestId('backup-scope-note')).toHaveTextContent(
      '完整冷备与恢复步骤见部署文档「数据、备份与恢复」；恢复前先停止服务。',
    );
    const confirm = within(dialog).getByRole('button', { name: '下载备份' });
    expect(confirm).toBeDisabled();

    await user.click(within(dialog).getByRole('checkbox'));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(apiMocks.backupExport).toHaveBeenCalledTimes(1));
    expect(createObjectURL).toHaveBeenCalled();
  });
});
