import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { copyText } from '@/lib/copy';
import { ProtectedCopyButton } from './copy-button';
import { useProtectedCopy } from './use-protected-copy';

vi.mock('@/lib/copy', () => ({ copyText: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), dismissAll: vi.fn() },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];

beforeEach(() => {
  vi.mocked(copyText).mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  for (const root of roots) act(() => root.unmount());
  roots = [];
  document.body.innerHTML = '';
});

function Harness({ hasToken, token = null }: { hasToken: boolean; token?: string | null }) {
  const copy = useProtectedCopy({
    objectKey: `test:${hasToken}:${token ?? ''}`,
    getToken: () => token,
    refresh: async () => {},
    buildUrl: (value) => (value ? `/sub/demo?token=${value}` : '/sub/demo'),
    hasToken,
  });
  return (
    <ProtectedCopyButton copy={copy} protectedLabel="复制受保护链接" publicLabel="复制公开地址" />
  );
}

function mount(ui: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(ui));
  roots.push(root);
  return {
    container,
    render: (next: React.ReactElement) => act(() => root.render(next)),
  };
}

describe('useProtectedCopy 状态同步', () => {
  it('清除密钥后 hasToken 变 false，按钮文案回到公开地址（SEC-12）', () => {
    const { container, render } = mount(<Harness hasToken />);
    expect(container.textContent).toContain('复制受保护链接');
    render(<Harness hasToken={false} />);
    expect(container.textContent).toContain('复制公开地址');
    expect(container.textContent).not.toContain('复制受保护链接');
  });
});

describe('useProtectedCopy 剪贴板敏感标记（P3-3）', () => {
  it('受保护链接以 sensitive 复制，确认后只写完整 URL', async () => {
    const { container } = mount(<Harness hasToken token="tok-123" />);
    fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    fireEvent.click(await screen.findByRole('button', { name: '复制链接' }));
    await waitFor(() =>
      expect(copyText).toHaveBeenCalledWith('/sub/demo?token=tok-123', { sensitive: true }),
    );
  });

  it('公开地址复制不带 sensitive，允许普通兜底', async () => {
    const { container } = mount(<Harness hasToken={false} />);
    fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    await waitFor(() => expect(copyText).toHaveBeenCalledWith('/sub/demo', { sensitive: false }));
  });
});
