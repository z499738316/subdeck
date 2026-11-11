import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

function Harness({ hasToken }: { hasToken: boolean }) {
  const copy = useProtectedCopy({
    objectKey: `test:${hasToken}`,
    getToken: () => null,
    refresh: async () => {},
    buildUrl: (token) => (token ? `/sub/demo?token=${token}` : '/sub/demo'),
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
