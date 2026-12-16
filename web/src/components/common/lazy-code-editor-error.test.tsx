import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LazyCodeEditor } from './lazy-code-editor';

/*
 * 模拟编辑器 chunk 导入失败：code-editor 导出 getter 抛错，
 * 验证同尺寸错误态、重试/刷新动作与弹窗/其他字段不受影响（此处验证错误态本身不白屏）。
 */
vi.mock('@/components/common/code-editor', () => ({
  get CodeEditor(): never {
    throw new Error('editor-chunk-failed');
  },
}));

describe('LazyCodeEditor 编辑器 chunk 加载失败', () => {
  it('同尺寸区域显示 ErrorState compact 标题/说明与重试、刷新页面', async () => {
    render(<LazyCodeEditor language="json" value="{}" height={300} ariaLabel="配置" />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('编辑器加载失败');
    expect(alert).toHaveTextContent('编辑器暂时无法加载，其他内容不受影响。');
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument();
    const shell = screen.getByTestId('code-editor-error');
    expect(shell.getAttribute('style')).toContain('height: 300px');
    expect(shell.className).toContain('sd-code-editor');
    expect(screen.queryByRole('status', { name: '正在加载编辑器' })).toBeNull();
  });

  it('重试重新挂载 lazy；仍失败时保持错误态', async () => {
    render(<LazyCodeEditor language="json" value="{}" height="min(46dvh, 440px)" />);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('编辑器加载失败');
    expect(screen.getByTestId('code-editor-error').getAttribute('style')).toContain(
      'height: min(46dvh, 440px)',
    );
  });
});
