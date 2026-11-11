import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { resourceSecretKey, secretVault } from '@/lib/secret-vault';
import { protectedAbsoluteUrl, publicAbsoluteUrl } from './editor-utils';
import { formFromResource } from './editor-schema';
import {
  ResourceSettingsDialog,
  type ResourceSettingsDialogProps,
} from './resource-settings-dialog';

const TOKEN = 'stored-secret-token-value';

const resource = {
  id: 7,
  slug: 'raw-7k2m9q1x',
  name: '演示配置',
  kind: 'raw',
  ruleType: '',
  behavior: 'classical',
  format: 'text',
  interval: 86400,
  description: '',
  sourceUrl: '',
  sourceAutoUpdate: false,
  sourceInterval: 3600,
  sourceSyncedAt: '',
  sourceCheckedAt: '',
  sourceError: '',
  ai: null,
  tvbox: null,
  enabled: true,
  revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  publicPath: '/raw/raw-7k2m9q1x.txt',
  stats: {},
} as ResourceDetail;

function dialogProps(
  overrides: Partial<ResourceSettingsDialogProps> = {},
): ResourceSettingsDialogProps {
  return {
    open: true,
    onOpenChange: vi.fn(),
    resource,
    form: formFromResource(resource),
    hasStoredToken: false,
    saving: false,
    submitError: null,
    fieldErrors: {},
    onSubmit: vi.fn(async () => true),
    onSynced: vi.fn(async () => undefined),
    ...overrides,
  };
}

afterEach(() => {
  secretVault.clear();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
});

function stubClipboard() {
  const writeText = vi.fn(async (_value: string) => undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

describe('ResourceSettingsDialog 公开地址', () => {
  it('删除了只读 slug 输入框', () => {
    render(<ResourceSettingsDialog {...dialogProps()} />);
    expect(screen.queryByTestId('field-slug')).toBeNull();
    expect(screen.queryByText('Slug（只读）')).toBeNull();
  });

  it('显示只读公开地址、随机生成说明与不含密钥提示', () => {
    render(<ResourceSettingsDialog {...dialogProps()} />);
    expect(screen.getByTestId('field-public-address').textContent).toBe(
      publicAbsoluteUrl(resource.publicPath),
    );
    expect(screen.getByText(/链接标识由系统随机生成，创建后固定，改名不改链接/)).not.toBeNull();
    expect(screen.getByText('公开地址不含访问密钥。')).not.toBeNull();
    expect(screen.getByRole('button', { name: '复制公开地址' })).not.toBeNull();
    expect(screen.queryByRole('button', { name: '复制受保护链接' })).toBeNull();
  });

  it('无 token 资源点击复制公开地址，写入不含 token 的公开 URL（P2-1）', async () => {
    const writeText = stubClipboard();
    render(<ResourceSettingsDialog {...dialogProps()} />);

    fireEvent.click(screen.getByTestId('action-copy-public-address'));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(publicAbsoluteUrl(resource.publicPath));
    });
    expect(String(writeText.mock.calls[0][0])).not.toContain('token=');
    expect(document.body.innerHTML).not.toContain('token=');
  });
});

describe('ResourceSettingsDialog 受保护链接', () => {
  it('受保护标记滞后但 vault 有密钥时仍走受保护确认，不复制公开地址', () => {
    const writeText = stubClipboard();
    secretVault.set(resourceSecretKey(resource.id), TOKEN);
    render(<ResourceSettingsDialog {...dialogProps({ hasStoredToken: false })} />);

    fireEvent.click(screen.getByTestId('action-copy-public-address'));

    expect(screen.getByRole('alertdialog')).not.toBeNull();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('有已存密钥时按钮改为复制受保护链接，且不回显明文', () => {
    secretVault.set(resourceSecretKey(resource.id), TOKEN);
    render(<ResourceSettingsDialog {...dialogProps({ hasStoredToken: true })} />);
    const button = screen.getByTestId('action-copy-public-address');
    expect(button.textContent).toContain('复制受保护链接');
    expect(screen.getByText(/公开地址不含访问密钥；复制受保护链接时才会拼接密钥/)).not.toBeNull();
    expect(document.body.innerHTML).not.toContain(TOKEN);
    for (const element of Array.from(document.body.querySelectorAll('*'))) {
      for (const { name, value } of Array.from(element.attributes)) {
        expect(value).not.toContain(TOKEN);
        expect(name).not.toContain(TOKEN);
      }
    }
  });

  it('复制受保护链接前弹出确认且不把 token 写入 DOM', () => {
    secretVault.set(resourceSecretKey(resource.id), TOKEN);
    render(<ResourceSettingsDialog {...dialogProps({ hasStoredToken: true })} />);
    fireEvent.click(screen.getByTestId('action-copy-public-address'));
    const confirm = screen.getByRole('alertdialog');
    expect(confirm.textContent).toContain('复制受保护的链接？');
    expect(confirm.textContent).toContain('链接包含访问密钥，请勿公开分享；完整值只写入剪贴板。');
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });
});

describe('ResourceSettingsDialog 受保护复制与 vault 刷新', () => {
  it('vault 空：refetch 一次仍无 token 时禁用并显示原因，不复制无 token 链接', async () => {
    const writeText = stubClipboard();
    const refresh = vi.spyOn(api, 'resource').mockResolvedValue({ resource } as never);
    render(<ResourceSettingsDialog {...dialogProps({ hasStoredToken: true })} />);
    fireEvent.click(screen.getByTestId('action-copy-public-address'));
    await waitFor(() => {
      expect(screen.getByText('无法读取访问密钥；请重试或先轮换')).not.toBeNull();
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.getByTestId('action-copy-public-address')).toBeDisabled();
    expect(document.body.innerHTML).not.toContain('?token=');
  });

  it('vault 空：refetch 拿到 token 后确认并复制完整受保护 URL', async () => {
    const writeText = stubClipboard();
    vi.spyOn(api, 'resource').mockImplementation(async () => {
      secretVault.set(resourceSecretKey(resource.id), TOKEN);
      return { resource } as never;
    });
    render(<ResourceSettingsDialog {...dialogProps({ hasStoredToken: true })} />);
    fireEvent.click(screen.getByTestId('action-copy-public-address'));
    await waitFor(() => expect(screen.getByRole('alertdialog')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '复制链接' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(protectedAbsoluteUrl(resource.publicPath, TOKEN)),
    );
  });
});
