import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResourceDetail } from '@/lib/api-types';
import ResourceEditorPage from './resource-editor-page';

vi.mock('@/components/common/code-editor', () => ({
  CodeEditor: () => <div data-testid="code-editor" />,
}));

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
    stats: {},
    content: 'demo',
    ...overrides,
  };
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
  vi.restoreAllMocks();
});

describe('资源编辑器不再提供资源公开链接', () => {
  it('页头/设置弹窗没有复制公开链接与访问密钥，只保留去聚合发布入口', () => {
    renderPage(resource({ stats: { hasAccessToken: true } }));

    expect(screen.queryByTestId('action-copy-public-link')).toBeNull();
    expect(screen.getByTestId('action-editor-aggregate')).not.toBeNull();
    expect(screen.queryByText('访问密钥已设置')).toBeNull();
    expect(screen.queryByText('公开可访问')).toBeNull();
    expect(document.body.textContent).not.toContain('/raw/raw-7k2m9q1x.txt');

    fireEvent.click(screen.getByTestId('action-open-settings'));
    const dialog = screen.getByTestId('dialog-resource-settings');
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector('[data-testid="field-public-address"]')).toBeNull();
    expect(dialog.querySelector('[data-testid="action-copy-public-address"]')).toBeNull();
    expect(dialog.querySelector('[data-testid="field-access-token"]')).toBeNull();
    expect(screen.queryByRole('switch', { name: '启用访问密钥' })).toBeNull();
    expect(dialog.textContent).toContain('公开链接与访问密钥请在聚合页创建');
  });

  it('编辑页检查器只提示聚合发布，不显示公开地址与访问密钥状态', () => {
    renderPage(resource());
    expect(screen.getByText(/公开链接请在聚合页创建/)).not.toBeNull();
    expect(screen.queryByText('无访问密钥')).toBeNull();
    expect(screen.queryByText('复制链接')).toBeNull();
  });
});
