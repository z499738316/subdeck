import { useRef } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { secretVault } from '@/lib/secret-vault';
import { RouteEffects } from './route-effects';

function Shell() {
  const mainRef = useRef<HTMLElement | null>(null);
  const navigate = useNavigate();
  return (
    <>
      <RouteEffects mainRef={mainRef} />
      <Link to="/next">前往下一页</Link>
      <button type="button" onClick={() => navigate('/start?tab=logs')}>
        程序化切换查询参数
      </button>
      <main ref={mainRef} tabIndex={-1} />
    </>
  );
}

function renderShell() {
  return render(
    <MemoryRouter initialEntries={['/start']}>
      <Routes>
        <Route path="*" element={<Shell />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('RouteEffects 密钥保险箱生命周期', () => {
  beforeEach(() => {
    secretVault.clear();
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  });

  it('pathname 变化时清空保险箱，避免上一页密钥残留', async () => {
    secretVault.set('resource:1', 'tok-route');
    renderShell();
    expect(secretVault.has('resource:1')).toBe(true);

    await userEvent.click(screen.getByRole('link', { name: '前往下一页' }));

    expect(secretVault.has('resource:1')).toBe(false);
  });

  it('应用壳卸载时清空保险箱', () => {
    secretVault.set('aggregate:2', 'tok-unmount');
    const view = renderShell();

    view.unmount();

    expect(secretVault.has('aggregate:2')).toBe(false);
  });
});

describe('RouteEffects 焦点管理', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  });

  it('pathname 变化后聚焦 main', async () => {
    renderShell();
    const main = document.querySelector('main');
    expect(main).not.toBeNull();

    await userEvent.click(screen.getByRole('link', { name: '前往下一页' }));

    expect(main).toHaveFocus();
  });

  it('仅查询参数变化时不抢焦点，保留 Tabs 键盘焦点', async () => {
    renderShell();
    const button = screen.getByRole('button', { name: '程序化切换查询参数' });

    await userEvent.click(button);

    expect(button).toHaveFocus();
  });
});

describe('RouteEffects 窗口标题（2.6.5 品牌）', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  });

  it('路由标题为 `${页面} · subdeck`', () => {
    renderShell();
    expect(document.title).toBe('资源 · subdeck');
  });
});
