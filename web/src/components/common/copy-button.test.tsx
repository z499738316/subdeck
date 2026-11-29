import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyText } from '@/lib/copy';
import type * as CopyModule from '@/lib/copy';
import { toast } from '@/lib/toast';
import { CopyButton, ProtectedCopyButton } from './copy-button';
import type { ProtectedCopyController } from './use-protected-copy';

vi.mock('@/lib/copy', async (importOriginal) => {
  const actual = await importOriginal<typeof CopyModule>();
  return { ...actual, copyText: vi.fn(actual.copyText) };
});
vi.mock('@/lib/toast', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    dismissAll: vi.fn(),
  },
}));

const PROTECTED_URL = 'https://deck.example.com/sub/sub-hidden?token=secret-token';
const PUBLIC_URL = 'https://deck.example.com/sub/sub-hidden';

beforeEach(async () => {
  const actual = await vi.importActual<typeof CopyModule>('@/lib/copy');
  vi.mocked(copyText).mockReset().mockImplementation(actual.copyText);
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
});

function stubClipboard(writeText: () => Promise<void>): void {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}

function stubExecCommand(result: boolean) {
  const exec = vi.fn(() => result);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
  return exec;
}

async function confirmProtectedCopy(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: '复制订阅链接' }));
  const confirm = await screen.findByRole('alertdialog');
  fireEvent.click(within(confirm).getByRole('button', { name: '复制链接' }));
}

function controller(overrides: Partial<ProtectedCopyController> = {}): ProtectedCopyController {
  return {
    loading: false,
    error: '',
    protectedMode: true,
    confirmOpen: false,
    setConfirmOpen: vi.fn(),
    requestCopy: vi.fn(),
    confirmCopy: vi.fn(),
    retry: vi.fn(),
    disabled: false,
    disabledReason: '',
    reasonId: 'copy-reason',
    reasonTone: 'muted',
    ...overrides,
  };
}

describe('CopyButton 可访问名称', () => {
  it('对象名统一用单个全角冒号分隔', () => {
    const { unmount } = render(<CopyButton label="复制链接" objectLabel="测试聚合" />);
    expect(screen.getByRole('button', { name: '复制链接：测试聚合' })).toBeInTheDocument();
    unmount();

    render(<CopyButton label="复制链接" objectLabel="：测试聚合：" />);
    expect(screen.getByRole('button', { name: '复制链接：测试聚合' })).toBeInTheDocument();
  });

  it('无对象名时只保留动作', () => {
    render(<CopyButton label="复制" />);
    expect(screen.getByRole('button', { name: '复制' })).toBeInTheDocument();
  });
});

describe('ProtectedCopyButton 可访问名称', () => {
  it('受保护模式与公开模式都只有一个分隔符', () => {
    const { unmount } = render(
      <ProtectedCopyButton
        copy={controller()}
        protectedLabel="复制受保护链接"
        publicLabel="复制链接"
        objectLabel="测试聚合"
        iconOnly
        data-testid="protected-copy"
      />,
    );
    expect(screen.getByTestId('protected-copy')).toHaveAccessibleName('复制受保护链接：测试聚合');
    unmount();

    render(
      <ProtectedCopyButton
        copy={controller({ protectedMode: false })}
        protectedLabel="复制受保护链接"
        publicLabel="复制链接"
        objectLabel="测试聚合"
        iconOnly
        data-testid="public-copy"
      />,
    );
    expect(screen.getByTestId('public-copy')).toHaveAccessibleName('复制链接：测试聚合');
  });
});

describe('CopyButton 受保护链接复制（R5）', () => {
  it('确认后以 sensitive 复制完整 URL，token 不进入 DOM', async () => {
    stubClipboard(async () => undefined);
    render(<CopyButton value={PROTECTED_URL} protectedLink label="复制订阅链接" />);
    fireEvent.click(screen.getByRole('button', { name: '复制订阅链接' }));
    expect(await screen.findByText('复制受保护的链接？')).toBeInTheDocument();
    expect(copyText).not.toHaveBeenCalled();

    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: '复制链接' }),
    );
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(vi.mocked(copyText).mock.calls[0]).toEqual([PROTECTED_URL, { sensitive: true }]);
    expect(toast.success).toHaveBeenCalledWith('已复制');
    expect(document.body.innerHTML).not.toContain('secret-token');
  });

  it('Clipboard 缺失时显示失败提示，不执行 textarea 兜底', async () => {
    const exec = stubExecCommand(true);
    render(<CopyButton value={PROTECTED_URL} protectedLink label="复制订阅链接" />);
    await confirmProtectedCopy();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('复制失败，请检查浏览器剪贴板权限'),
    );
    expect(exec).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(document.body.innerHTML).not.toContain('secret-token');
  });

  it('公开链接不带 sensitive，Clipboard 缺失时仍走 textarea 兜底', async () => {
    const exec = stubExecCommand(true);
    render(<CopyButton value={PUBLIC_URL} label="复制" />);
    fireEvent.click(screen.getByRole('button', { name: '复制' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('已复制'));
    expect(exec).toHaveBeenCalledWith('copy');
    expect(vi.mocked(copyText).mock.calls[0]).toEqual([PUBLIC_URL]);
  });
});
