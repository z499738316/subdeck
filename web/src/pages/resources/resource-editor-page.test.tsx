import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { resourceSecretKey, secretVault } from '@/lib/secret-vault';
import { protectedAbsoluteUrl } from './editor/editor-utils';
import ResourceEditorPage from './resource-editor-page';

vi.mock('@/components/common/code-editor', () => ({
  CodeEditor: () => <div data-testid="code-editor" />,
}));

const TOKEN = 'stored-secret-token-value';
const ID = 7;

function resource(overrides: Partial<ResourceDetail> = {}): ResourceDetail {
  return {
    id: ID,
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
    content: 'demo',
    ...overrides,
  };
}

function stubClipboard() {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

function renderPage(res: ResourceDetail) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      {
        path: '/r/:id',
        element: <ResourceEditorPage resource={res} reload={async () => undefined} />,
      },
    ],
    { initialEntries: [`/r/${res.id}`] },
  );
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  secretVault.clear();
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.restoreAllMocks();
});

describe('资源编辑器复制公开地址（P2-1 / P3-2）', () => {
  it('缓存标记有密钥、vault 为空时显示受保护链接，点击 refetch 后二次确认再复制', async () => {
    const writeText = stubClipboard();
    const refresh = vi.spyOn(api, 'resource').mockImplementation(async () => {
      secretVault.set(resourceSecretKey(ID), TOKEN);
      return { resource: resource() } as never;
    });
    renderPage(resource({ stats: { hasAccessToken: true } }));

    expect(screen.getByText('访问密钥已设置')).not.toBeNull();
    fireEvent.click(screen.getByTestId('action-open-settings'));
    const copyButton = screen.getByTestId('action-copy-public-address');
    expect(copyButton.textContent).toContain('复制受保护链接');

    fireEvent.click(copyButton);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    const confirm = await screen.findByRole('alertdialog');
    expect(writeText).not.toHaveBeenCalled();

    fireEvent.click(within(confirm).getByRole('button', { name: '复制链接' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(protectedAbsoluteUrl(resource().publicPath, TOKEN)),
    );
  });

  it('无密钥资源显示复制公开地址，点击直接复制公开 URL', async () => {
    const writeText = stubClipboard();
    const refresh = vi.spyOn(api, 'resource');
    renderPage(resource());

    expect(screen.getByText('无访问密钥')).not.toBeNull();
    fireEvent.click(screen.getByTestId('action-open-settings'));
    const copyButton = screen.getByTestId('action-copy-public-address');
    expect(copyButton.textContent).toContain('复制公开地址');

    fireEvent.click(copyButton);

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(`${window.location.origin}${resource().publicPath}`),
    );
    expect(refresh).not.toHaveBeenCalled();
  });
});
