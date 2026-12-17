import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CodeEditorLoading, LazyCodeEditor } from './lazy-code-editor';

vi.mock('@/components/common/code-editor', () => ({
  CodeEditor: (props: {
    language?: string;
    height?: number | string;
    ariaLabel?: string;
    value?: string;
  }) => (
    <div
      data-testid="mock-code-editor"
      data-language={props.language}
      data-height={String(props.height)}
      data-aria-label={props.ariaLabel}
    >
      {props.value}
    </div>
  ),
}));

describe('CodeEditorLoading 占位', () => {
  it('与传入 height 同高、带边框/背景/圆角，3–5 条 sd-skeleton 与 role=status', () => {
    const { container } = render(<CodeEditorLoading height="clamp(480px, 64dvh, 720px)" />);
    const outer = container.firstElementChild as HTMLElement;
    expect(outer.getAttribute('style')).toContain('height: clamp(480px, 64dvh, 720px)');
    expect(outer.className).toContain('sd-code-editor');
    expect(outer.className).toContain('border-border-control');
    expect(outer.className).toContain('bg-code-bg');
    expect(outer.className).toContain('rounded-sm');
    const status = screen.getByRole('status', { name: '正在加载编辑器' });
    expect(status).toHaveAttribute('aria-busy', 'true');
    const lines = status.querySelectorAll('.sd-skeleton');
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.length).toBeLessThanOrEqual(5);
  });

  it('未传 height 时使用与 CodeEditor 相同的默认高度 320px', () => {
    render(<CodeEditorLoading />);
    const outer = screen.getByTestId('code-editor-loading');
    expect(outer.getAttribute('style')).toContain('height: 320px');
  });
});

describe('LazyCodeEditor 懒加载', () => {
  it('加载中先渲染编辑器骨架，chunk 到达后传入 language/height 渲染真实编辑器', async () => {
    render(
      <LazyCodeEditor language="yaml" value="proxies: []" height={280} ariaLabel="整包配置" />,
    );
    expect(screen.getByRole('status', { name: '正在加载编辑器' })).toBeInTheDocument();
    const editor = await screen.findByTestId('mock-code-editor');
    expect(editor).toHaveAttribute('data-language', 'yaml');
    expect(editor).toHaveAttribute('data-height', '280');
    expect(editor).toHaveAttribute('data-aria-label', '整包配置');
    expect(editor).toHaveTextContent('proxies: []');
    expect(screen.queryByRole('status', { name: '正在加载编辑器' })).toBeNull();
  });
});
