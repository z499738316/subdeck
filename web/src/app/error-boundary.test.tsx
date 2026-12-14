import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ErrorBoundaryPage } from './error-boundary';

function renderPage(initialPath = '/broken') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/broken" element={<ErrorBoundaryPage />} />
        <Route path="/" element={<p>资源首页</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('ErrorBoundaryPage（2.6.5 品牌）', () => {
  it('错误卡片带哨兵 testid，品牌行 + 遇到问题，保留刷新/返回动作', () => {
    renderPage();
    const card = screen.getByTestId('error-boundary');
    expect(within(card).getByRole('heading', { level: 1, name: '遇到问题' })).toBeInTheDocument();
    expect(within(card).getByTestId('brand-logo')).toHaveAttribute('width', '28');
    expect(within(card).getByTestId('brand-wordmark')).toHaveTextContent('subdeck');
    expect(within(card).getByTestId('brand-wordmark')).toHaveAttribute('data-size', 'xl');
    expect(within(card).getByRole('button', { name: '刷新页面' })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: '返回资源' })).toBeInTheDocument();
  });

  it('不渲染旧品牌文案与直连错误标题', () => {
    renderPage();
    expect(screen.queryByText('订阅控制台')).toBeNull();
    expect(screen.queryByText('订阅控制台遇到问题')).toBeNull();
    expect(screen.queryByText('Sub-Deck')).toBeNull();
  });

  it('返回资源按钮回到首页', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: '返回资源' }));
    expect(screen.getByText('资源首页')).toBeInTheDocument();
  });
});
