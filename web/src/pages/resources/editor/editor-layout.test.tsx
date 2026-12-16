import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';

vi.mock('@/components/common/code-editor', () => ({
  CodeEditor: (props: { height?: string | number }) => (
    <div data-testid="code-editor" data-height={String(props.height)} />
  ),
}));

import { EditorPageHeader, type EditorPageHeaderProps } from './editor-page-header';
import { EditorToolbar, type EditorToolbarProps } from './editor-toolbar';
import { EditorWorkspace } from './editor-workspace';

function detail(partial: Partial<ResourceView> = {}): ResourceView {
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
    stats: {},
    content: '',
    ...partial,
  };
}

const resource = detail();

function renderEditor(element: ReactElement) {
  return render(<MemoryRouter initialEntries={['/r/1']}>{element}</MemoryRouter>);
}

function headerProps(overrides: Partial<EditorPageHeaderProps> = {}): EditorPageHeaderProps {
  return {
    resource,
    dirty: false,
    saving: false,
    enabled: true,
    stats: { lines: 3, bytes: 512, entries: 0 },
    onSave: vi.fn(),
    onToggleEnabled: vi.fn(),
    onOpenVersions: vi.fn(),
    onOpenSettings: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  };
}

function renderHeader(overrides: Partial<EditorPageHeaderProps> = {}) {
  return renderEditor(<EditorPageHeader {...headerProps(overrides)} />);
}

describe('编辑器页头 sticky 偏移', () => {
  it('页头相对框内滚动容器吸顶（top-0），不再用视口偏移 token 或单独安全区', () => {
    renderHeader();
    const header = screen.getByTestId('resource-editor-header');

    expect(header.className).toContain('sticky');
    expect(header.className).toMatch(/\btop-0\b/);
    expect(header.className).not.toContain('layout-sticky-top');
    expect(header.className).not.toContain('layout-tabbar');
    expect(header.className).not.toContain('env(safe-area-inset-top)');
    expect(header.className).not.toContain('lg:top-[var(--layout-appbar)]');
    expect(screen.getByLabelText('启用')).toHaveAttribute('id', 'resource-enabled');
    expect(screen.getByTestId('action-toggle-enabled')).toHaveAttribute('id', 'resource-enabled');
    expect(screen.queryByTestId('editor-bar')).toBeNull();
  });

  it('页头摘要为语言 + 行数 + 字节，单行可截断；不再展示资源公开地址', () => {
    renderHeader();
    const summary = screen.getByText('Text · 3 行 · 512 B');
    expect(summary.tagName).toBe('P');
    expect(summary.getAttribute('title')).toBe('Text · 3 行 · 512 B');
    expect(summary.className).toContain('truncate');
    expect(document.body.textContent).not.toContain('/raw/demo.txt');
  });

  it('页头不再提供复制公开链接，改为去聚合发布入口', () => {
    renderHeader();
    expect(screen.queryByTestId('action-copy-public-link')).toBeNull();
    const aggregate = screen.getByTestId('action-editor-aggregate');
    expect(aggregate.getAttribute('aria-label')).toBe('去聚合发布');
    expect(aggregate.getAttribute('title')).toBe('公开链接在聚合页创建');
  });

  it('clean 不渲染未保存标记且保存禁用；dirty 才渲染唯一标记', () => {
    const view = renderHeader();
    expect(screen.queryByTestId('editor-dirty')).toBeNull();
    expect(screen.getByTestId('editor-save')).toBeDisabled();
    expect(screen.getByTestId('editor-save')).toHaveAttribute('title', '没有未保存修改');
    expect(screen.getByText('已保存')).not.toBeNull();

    view.rerender(
      <MemoryRouter initialEntries={['/r/1']}>
        <EditorPageHeader {...headerProps({ dirty: true })} />
      </MemoryRouter>,
    );
    expect(screen.getAllByTestId('editor-dirty')).toHaveLength(1);
    expect(screen.getByTestId('editor-dirty').textContent).toBe('未保存');
    expect(screen.getByTestId('editor-save')).toBeEnabled();
    expect(screen.getByText('有未保存修改')).not.toBeNull();
  });

  it('保存中状态由壳的 role=status 输出', () => {
    renderHeader({ dirty: true, saving: true });
    const status = screen.getAllByRole('status').find((node) => node.textContent === '正在保存');
    expect(status).toBeTruthy();
    expect(screen.getByTestId('editor-save')).toBeDisabled();
  });
});

function toolbarProps(overrides: Partial<EditorToolbarProps> = {}): EditorToolbarProps {
  return {
    resource,
    content: 'a',
    canFormat: false,
    onValidate: vi.fn(),
    onFormat: vi.fn(),
    onImport: vi.fn(),
    onDownload: vi.fn(),
    onOpenVersions: vi.fn(),
    onOpenSettings: vi.fn(),
    ...overrides,
  };
}

describe('内容分区工具栏', () => {
  it('第二层工具栏不 sticky，避免与页头叠层', () => {
    renderEditor(<EditorToolbar {...toolbarProps()} />);
    expect(screen.getByTestId('editor-toolbar').className).not.toContain('sticky');
  });

  it('无来源地址时不渲染同步按钮', () => {
    renderEditor(<EditorToolbar {...toolbarProps({ onSync: vi.fn() })} />);
    expect(screen.queryByTestId('action-editor-sync')).toBeNull();
  });

  it('有来源地址时左组第 1 个渲染「同步」，点击触发 onSync', () => {
    const onSync = vi.fn();
    renderEditor(
      <EditorToolbar
        {...toolbarProps({
          resource: detail({ sourceUrl: 'https://upstream.example/a.txt' }),
          onSync,
        })}
      />,
    );
    const button = screen.getByTestId('action-editor-sync');
    expect(button.getAttribute('title')).toBe('从来源同步');
    expect(button.textContent).toContain('同步');
    expect(screen.getByTestId('editor-toolbar').firstElementChild).toBe(button);
    fireEvent.click(button);
    expect(onSync).toHaveBeenCalledTimes(1);
  });

  it('同步进行中按钮禁用', () => {
    renderEditor(
      <EditorToolbar
        {...toolbarProps({
          resource: detail({ sourceUrl: 'https://upstream.example/a.txt' }),
          onSync: vi.fn(),
          syncing: true,
        })}
      />,
    );
    expect(screen.getByTestId('action-editor-sync')).toBeDisabled();
  });
});

describe('编辑器 CodeMirror 高度', () => {
  it('高度使用 clamp，保留编辑器内部滚动', async () => {
    renderEditor(
      <EditorWorkspace
        resource={resource}
        content="a"
        setContent={vi.fn()}
        stats={{ lines: 1, bytes: 1, entries: 0 }}
        onOpenVersions={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    expect((await screen.findByTestId('code-editor')).getAttribute('data-height')).toBe(
      'clamp(480px, 64dvh, 720px)',
    );
  });
});
