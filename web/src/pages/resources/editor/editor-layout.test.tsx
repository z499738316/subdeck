import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { ResourceDetail } from '@/lib/api-types';

vi.mock('@/components/common/code-editor', () => ({
  CodeEditor: (props: { height?: string | number }) => (
    <div data-testid="code-editor" data-height={String(props.height)} />
  ),
}));

import { EditorBar } from './editor-bar';
import { EditorToolbar } from './editor-toolbar';
import { EditorWorkspace } from './editor-workspace';

function detail(partial: Partial<ResourceDetail> = {}): ResourceDetail {
  return {
    id: 1,
    slug: 'demo',
    name: 'demo',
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
    createdAt: '',
    updatedAt: '',
    publicPath: '/raw/demo.txt',
    stats: {},
    ...partial,
  };
}

const resource = detail();

function renderEditor(element: ReactElement) {
  return render(<MemoryRouter initialEntries={['/r/1']}>{element}</MemoryRouter>);
}

describe('编辑器 sticky 偏移与高度', () => {
  it('EditorBar 使用顶栏 token + 安全区，不再用 top-0 硬编码', () => {
    renderEditor(
      <EditorBar
        resource={resource}
        dirty={false}
        saving={false}
        enabled
        onSave={vi.fn()}
        onToggleEnabled={vi.fn()}
        onOpenVersions={vi.fn()}
        onOpenSettings={vi.fn()}
        onDuplicate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    const bar = screen.getByTestId('editor-bar');

    expect(bar.className).toContain('sticky');
    expect(screen.getByLabelText('启用')).toHaveAttribute('id', 'resource-enabled');
    expect(bar.className).toContain('top-[calc(var(--layout-appbar)+env(safe-area-inset-top))]');
    expect(bar.className).toContain('lg:top-[var(--layout-appbar)]');
    expect(bar.className).not.toMatch(/\btop-0\b/);
  });

  it('第二层工具栏不 sticky，避免与 EditorBar 叠层', () => {
    renderEditor(
      <EditorToolbar
        resource={resource}
        content="a"
        canFormat={false}
        onValidate={vi.fn()}
        onFormat={vi.fn()}
        onImport={vi.fn()}
        onDownload={vi.fn()}
        onOpenVersions={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );
    const toolbar = screen.getByTestId('editor-toolbar');

    expect(toolbar.className).not.toContain('sticky');
  });
});

describe('编辑器 CodeMirror 高度', () => {
  it('高度使用 clamp，保留编辑器内部滚动', () => {
    renderEditor(
      <EditorWorkspace
        resource={resource}
        content="a"
        setContent={vi.fn()}
        stats={{ lines: 1, bytes: 1, entries: 0 }}
        hasStoredToken={false}
        onOpenSettings={vi.fn()}
        onOpenVersions={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    expect(screen.getByTestId('code-editor').getAttribute('data-height')).toBe(
      'clamp(320px, 64dvh, 720px)',
    );
  });
});
