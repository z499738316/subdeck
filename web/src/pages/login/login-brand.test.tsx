import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AuthFooter, AuthUnavailable } from './login-brand';

/*
 * 登录页非表单品牌面（2.6.5 / 02-ui §3）：
 * 登录不可用页 = 错误态品牌行；页脚 = 版权 + 备案 + 版本。
 */
describe('AuthUnavailable', () => {
  it('品牌行 28 logo + 20 字标，标题/说明为 subdeck', () => {
    render(<AuthUnavailable onRetry={() => {}} />);
    const logo = screen.getByTestId('brand-logo');
    expect(logo).toHaveAttribute('width', '28');
    const wordmark = screen.getByTestId('brand-wordmark');
    expect(wordmark).toHaveTextContent('subdeck');
    expect(wordmark).toHaveAttribute('data-size', 'xl');
    expect(screen.getByRole('heading', { level: 1, name: '无法连接 subdeck' })).toBeInTheDocument();
    expect(screen.getByText('请确认 subdeck 已启动，然后重试。')).toBeInTheDocument();
  });

  it('不出现旧品牌名，重试按钮回调可用', async () => {
    const onRetry = vi.fn();
    const user = userEvent.setup();
    render(<AuthUnavailable onRetry={onRetry} />);
    expect(screen.queryByText('订阅控制台')).toBeNull();
    expect(screen.queryByText('无法连接订阅控制台')).toBeNull();
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('AuthFooter', () => {
  it('© 2026 subdeck + 备案 + 版本，无旧品牌名', () => {
    render(<AuthFooter icpNumber="渝ICP备00000000号-1" policeNumber="" version="9.9.9" />);
    const footer = screen.getByRole('contentinfo');
    expect(within(footer).getByText('© 2026 subdeck')).toBeInTheDocument();
    expect(within(footer).getByText('v9.9.9')).toBeInTheDocument();
    expect(within(footer).getByRole('link', { name: /渝ICP备00000000号-1/ })).toBeInTheDocument();
    expect(screen.queryByText('© 2026 订阅控制台')).toBeNull();
  });
});
