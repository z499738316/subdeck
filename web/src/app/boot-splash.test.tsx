import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BootSplash } from './boot-splash';

/*
 * 启动加载态（2.6.5 / 02-ui §3 表面矩阵）：
 * 与 web/index.html 静态首帧同品牌几何；品牌行 aria-hidden，状态文本已含 subdeck。
 */
describe('BootSplash', () => {
  it('品牌行 32 logo + 14 字标，状态文本默认 正在启动 subdeck', () => {
    render(<BootSplash />);
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.getByText('正在启动 subdeck')).toBeInTheDocument();

    const logo = screen.getByTestId('brand-logo');
    expect(logo).toHaveAttribute('width', '32');
    expect(logo).toHaveAttribute('height', '32');
    const wordmark = screen.getByTestId('brand-wordmark');
    expect(wordmark).toHaveTextContent('subdeck');
    expect(wordmark).toHaveAttribute('data-size', 'sm');
    expect(wordmark.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('不渲染旧三竖条与旧品牌文案', () => {
    const { container } = render(<BootSplash />);
    expect(container.querySelector('.boot-mark')).toBeNull();
    expect(screen.queryByText('订阅控制台')).toBeNull();
    expect(screen.queryByText('Sub-Deck')).toBeNull();
  });

  it('自定义 label 仍按同一品牌结构渲染', () => {
    render(<BootSplash label="正在检查会话" />);
    expect(screen.getByText('正在检查会话')).toBeInTheDocument();
    expect(within(screen.getByRole('status')).getByTestId('brand-wordmark')).toHaveTextContent(
      'subdeck',
    );
  });
});
