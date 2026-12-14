import { useRef } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, useNavigate } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { RouteEffects } from './route-effects';

/**
 * 2.6.3：路由复位作用于框内滚动容器（scrollTop），不再调用 window.scrollTo。
 * jsdom 无布局，用可写 scrollTop 的属性替身并派发 scroll 事件模拟真实滚动，
 * 让 RouteEffects 的滚动监听记录最近位置。
 */

function makeScrollable(element: HTMLElement): void {
  let value = 0;
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => value,
    set: (next: number) => {
      value = next;
      element.dispatchEvent(new Event('scroll'));
    },
  });
}

let nextIndex = 0;

function Harness() {
  const mainRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const navigate = useNavigate();
  const goNext = () => navigate(`/next-${(nextIndex += 1)}`);
  return (
    <>
      <RouteEffects mainRef={mainRef} scrollRef={scrollRef} />
      <Link to="/link-target">前往下一页</Link>
      <Link to="/search-base?tab=logs">切换查询参数</Link>
      <button type="button" onClick={goNext}>
        下一条
      </button>
      <button type="button" onClick={() => navigate(-1)}>
        后退
      </button>
      <button type="button" onClick={() => navigate(1)}>
        前进
      </button>
      <button type="button" onClick={() => navigate(-21)}>
        后退 21 步
      </button>
      <div ref={scrollRef} data-testid="test-scroller" />
      <main ref={mainRef} tabIndex={-1} data-testid="test-main" />
    </>
  );
}

function renderShell(initialEntries: string[] = ['/start']) {
  const view = render(
    <MemoryRouter initialEntries={initialEntries}>
      <Harness />
    </MemoryRouter>,
  );
  const scroller = screen.getByTestId('test-scroller');
  makeScrollable(scroller);
  return { ...view, scroller };
}

function scrollTo(scroller: HTMLElement, value: number): void {
  scroller.scrollTop = value;
}

describe('RouteEffects 框内滚动复位', () => {
  it('PUSH 切换路由回到滚动容器顶部', async () => {
    const { scroller } = renderShell(['/push-start']);
    scrollTo(scroller, 320);
    expect(scroller.scrollTop).toBe(320);

    await userEvent.click(screen.getByRole('link', { name: '前往下一页' }));

    await waitFor(() => expect(scroller.scrollTop).toBe(0), { timeout: 5000 });
    expect(document.activeElement).toBe(screen.getByTestId('test-main'));
  });

  it('POP 后退恢复该 key 上次框内位置，前进按 PUSH 回顶', async () => {
    const { scroller } = renderShell(['/pop-start']);
    scrollTo(scroller, 250);

    await userEvent.click(screen.getByRole('link', { name: '前往下一页' }));
    await waitFor(() => expect(scroller.scrollTop).toBe(0), { timeout: 5000 });

    await userEvent.click(screen.getByRole('button', { name: '后退' }));
    await waitFor(() => expect(scroller.scrollTop).toBe(250), { timeout: 5000 });

    await userEvent.click(screen.getByRole('button', { name: '前进' }));
    await waitFor(() => expect(scroller.scrollTop).toBe(0), { timeout: 5000 });
  }, 15_000);

  it('POP 恢复的下一帧重试已取消，不覆盖随后前进的位置', async () => {
    const pending = new Map<number, FrameRequestCallback>();
    let nextId = 0;
    const raf = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      nextId += 1;
      pending.set(nextId, callback);
      return nextId;
    });
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id) => {
      pending.delete(id);
    });
    try {
      const { scroller } = renderShell(['/frame-pop-start']);
      scrollTo(scroller, 180);

      await userEvent.click(screen.getByRole('link', { name: '前往下一页' }));
      await waitFor(() => expect(scroller.scrollTop).toBe(0), { timeout: 5000 });

      await userEvent.click(screen.getByRole('button', { name: '后退' }));
      await waitFor(() => expect(scroller.scrollTop).toBe(180), { timeout: 5000 });

      await userEvent.click(screen.getByRole('button', { name: '前进' }));
      await waitFor(() => expect(scroller.scrollTop).toBe(0), { timeout: 5000 });
      expect(pending.size).toBe(0);
    } finally {
      raf.mockRestore();
      cancel.mockRestore();
    }
  });
});

describe('RouteEffects 查询参数与缓存', () => {
  it('查询参数变化的非 POP 回顶，且不清空其他路由缓存', async () => {
    const { scroller } = renderShell(['/search-base']);
    scrollTo(scroller, 120);

    const searchLink = screen.getByRole('link', { name: '切换查询参数' });
    await userEvent.click(searchLink);
    await waitFor(() => expect(scroller.scrollTop, '查询参数非 POP 回框顶').toBe(0), {
      timeout: 5000,
    });
    expect(searchLink, '查询参数变化不抢焦点').toHaveFocus();

    await userEvent.click(screen.getByRole('button', { name: '后退' }));
    await waitFor(() => expect(scroller.scrollTop, '旧 key 位置保留，后退恢复').toBe(120), {
      timeout: 5000,
    });
  });

  it('仅 pathname 变化才聚焦 main', async () => {
    renderShell(['/focus-start']);
    const main = screen.getByTestId('test-main');
    expect(main).not.toHaveFocus();

    await userEvent.click(screen.getByRole('link', { name: '前往下一页' }));

    expect(main).toHaveFocus();
  });

  it('内存缓存上限 20 条：第 21 个 key 淘汰最旧，直接后退 21 步回顶（近似断言）', async () => {
    nextIndex = 0;
    const { scroller } = renderShell(['/limit-0']);
    scrollTo(scroller, 500);

    const next = screen.getByRole('button', { name: '下一条' });
    for (let index = 0; index < 21; index += 1) {
      await userEvent.click(next);
    }

    // 21 次前进后最旧的 /limit-0 已被 LRU 淘汰；直接 POP 回去应回到顶部而不是 500。
    await userEvent.click(screen.getByRole('button', { name: '后退 21 步' }));
    await waitFor(() => expect(scroller.scrollTop).toBe(0), { timeout: 5000 });
  }, 15_000);
});

describe('RouteEffects 窗口标题（2.6.5 品牌）', () => {
  it('路由标题为 `${页面} · subdeck`', () => {
    renderShell();
    expect(document.title).toBe('资源 · subdeck');
  });
});

describe('RouteEffects 不依赖 window 滚动', () => {
  it('不再调用 window.scrollTo', async () => {
    const scrollToSpy = vi.spyOn(window, 'scrollTo');
    renderShell(['/no-window-scroll']);
    await userEvent.click(screen.getByRole('link', { name: '前往下一页' }));
    expect(scrollToSpy).not.toHaveBeenCalled();
    scrollToSpy.mockRestore();
  });
});
