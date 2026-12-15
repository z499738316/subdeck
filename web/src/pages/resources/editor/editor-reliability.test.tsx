import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OpmlEditor } from './opml-editor';
import { emptyOpml } from './opml-content';

describe('OPML 编辑器可靠性（R1）', () => {
  it('空清单不显示红色校验，预览按钮禁用并提示先添加 Feed', () => {
    render(<OpmlEditor doc={emptyOpml()} issues={[]} onChange={vi.fn()} onPreview={vi.fn()} />);
    expect(screen.getByText('还没有 Feed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加第一条' })).toBeInTheDocument();
    expect(screen.queryByText('OPML 校验提示（保存时服务端会再次校验）')).toBeNull();
    const preview = screen.getByTestId('action-preview-opml');
    expect(preview).toBeDisabled();
    expect(preview).toHaveAttribute('title', '添加 Feed 后可预览');
  });

  it('显式清空已有清单时在 Feeds 区上方显示错误并聚焦', () => {
    const doc = {
      version: 1 as const,
      title: '我的清单',
      feeds: [{ title: '源', xmlUrl: 'https://example.com/feed.xml' }],
    };
    render(
      <OpmlEditor
        doc={doc}
        issues={[]}
        contentError="至少保留 1 个 Feed；现有清单不能清空。"
        onChange={vi.fn()}
        onPreview={vi.fn()}
      />,
    );
    const alert = screen.getByTestId('opml-content-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('至少保留 1 个 Feed；现有清单不能清空。');
    expect(alert).toHaveFocus();
  });
});
