import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ClusterEditor } from './use-cluster-editor';
import { ModelToolbar } from './model-toolbar';

const ADD_LIMIT_REASON = '已达上限：单个集群最多 50 个模型，请拆分集群。';

function makeRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    effectiveType: index === 0 ? 'chat' : 'embedding',
    enabled: index % 2 === 0,
  }));
}

function makeEditor(
  overrides: {
    rowCount?: number;
    saving?: boolean;
    mutating?: boolean;
    baseUrl?: string;
    loading?: boolean;
  } = {},
) {
  const setOpen = vi.fn();
  const open = vi.fn();
  const rows = makeRows(overrides.rowCount ?? 2);
  const editor = {
    rows,
    modelFilter: { query: '', type: 'all', enabled: 'all' },
    setModelFilter: vi.fn(),
    visibleRowIndexes: rows.map((_, index) => index),
    values: { baseUrl: overrides.baseUrl ?? 'https://api.example.com', auth: 'auto' },
    saving: overrides.saving ?? false,
    keys: { mutating: overrides.mutating ?? false },
    fetch: { loading: overrides.loading ?? false, setOpen },
    drawer: { open },
  } as unknown as ClusterEditor;
  return { editor, setOpen, open };
}

describe('ModelToolbar · 从上游获取模型', () => {
  it('前置满足时可点击并打开 FetchModels', () => {
    const { editor, setOpen } = makeEditor();
    render(<ModelToolbar editor={editor} />);
    const button = screen.getByTestId('model-fetch');
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent('从上游获取模型');
    fireEvent.click(button);
    expect(setOpen).toHaveBeenCalledWith(true);
  });

  it('保存中禁用并给出原因', () => {
    const { editor } = makeEditor({ saving: true });
    render(<ModelToolbar editor={editor} />);
    const button = screen.getByTestId('model-fetch');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '正在保存，请稍候');
  });

  it('密钥操作中禁用并给出原因', () => {
    const { editor } = makeEditor({ mutating: true });
    render(<ModelToolbar editor={editor} />);
    const button = screen.getByTestId('model-fetch');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '密钥操作进行中，请稍候');
  });

  it('接口地址为空时禁用并给出原因', () => {
    const { editor } = makeEditor({ baseUrl: '   ' });
    render(<ModelToolbar editor={editor} />);
    const button = screen.getByTestId('model-fetch');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '先填写接口地址。');
  });

  it('获取中显示 loading 文案', () => {
    const { editor } = makeEditor({ loading: true });
    render(<ModelToolbar editor={editor} />);
    const button = screen.getByTestId('model-fetch');
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('正在获取…');
    expect(button).toHaveAttribute('aria-busy', 'true');
  });
});

describe('ModelToolbar · 添加模型上限', () => {
  it('未达上限时打开新建抽屉', () => {
    const { editor, open } = makeEditor({ rowCount: 2 });
    render(<ModelToolbar editor={editor} />);
    fireEvent.click(screen.getByTestId('model-add'));
    expect(open).toHaveBeenCalledWith({ index: 2, mode: 'create' });
  });

  it('达到 50 时禁用并给出原因', () => {
    const { editor, open } = makeEditor({ rowCount: 50 });
    render(<ModelToolbar editor={editor} />);
    const button = screen.getByTestId('model-add');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', ADD_LIMIT_REASON);
    fireEvent.click(button);
    expect(open).not.toHaveBeenCalled();
  });
});
