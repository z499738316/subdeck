import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSceneRuntime } from './use-scene-effects';

function Harness() {
  useSceneRuntime();
  return (
    <div>
      <div data-sd-spotlight="true" data-testid="card">
        <span data-testid="card-inner">卡片</span>
      </div>
      <div data-testid="plain">空白</div>
    </div>
  );
}

let rafCallbacks: Map<number, FrameRequestCallback>;
let nextFrameId: number;
let requestFrame: ReturnType<typeof vi.fn>;
let cancelFrame: ReturnType<typeof vi.fn>;
let rectSpy: ReturnType<typeof vi.spyOn>;

function flushFrame(time = 16): void {
  const callbacks = [...rafCallbacks.values()];
  rafCallbacks.clear();
  for (const callback of callbacks) callback(time);
}

function move(target: Element, clientX: number, clientY: number): void {
  act(() => {
    target.dispatchEvent(
      new MouseEvent('pointermove', { bubbles: true, clientX, clientY, relatedTarget: null }),
    );
  });
}

function mouseOut(target: Element, relatedTarget: EventTarget | null): void {
  act(() => {
    target.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget }));
  });
}

beforeEach(() => {
  document.documentElement.setAttribute('data-theme', 'light');
  document.documentElement.removeAttribute('data-sd-motion');
  document.documentElement.removeAttribute('data-sd-spotlight');
  Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, value: 8 });
  Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value: 8 });
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: query === '(min-width: 900px)' || query === '(hover: hover) and (pointer: fine)',
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as unknown as MediaQueryList,
  );
  rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        width: 200,
        height: 100,
        left: 10,
        top: 20,
        right: 210,
        bottom: 120,
        x: 10,
        y: 20,
        toJSON: () => ({}),
      }) as DOMRect,
  );
  rafCallbacks = new Map();
  nextFrameId = 0;
  requestFrame = vi.fn((callback: FrameRequestCallback) => {
    const id = ++nextFrameId;
    rafCallbacks.set(id, callback);
    return id;
  });
  cancelFrame = vi.fn((id: number) => {
    rafCallbacks.delete(id);
  });
  vi.stubGlobal('requestAnimationFrame', requestFrame);
  vi.stubGlobal('cancelAnimationFrame', cancelFrame);
  window.requestAnimationFrame = requestFrame as unknown as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = cancelFrame as unknown as typeof window.cancelAnimationFrame;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('非卡片区域移动不写 html，也不写任何元素', () => {
  render(<Harness />);
  expect(document.documentElement.dataset.sdMotion).toBe('full');
  expect(document.documentElement.dataset.sdSpotlight).toBe('on');
  rectSpy.mockClear();

  move(screen.getByTestId('plain'), 50, 60);
  act(() => flushFrame());
  move(document.body, 80, 90);
  act(() => flushFrame());

  expect(document.documentElement.style.getPropertyValue('--sd-spot-x')).toBe('');
  expect(document.documentElement.style.getPropertyValue('--sd-spot-y')).toBe('');
  expect(screen.getByTestId('plain').style.getPropertyValue('--sd-spot-x')).toBe('');
  expect(rectSpy).not.toHaveBeenCalled();
});

it('pointermove 只记录坐标，rAF 内每帧最多一次布局读取', () => {
  render(<Harness />);
  const card = screen.getByTestId('card');
  const inner = screen.getByTestId('card-inner');
  rectSpy.mockClear();

  for (let index = 0; index < 10; index += 1) {
    move(inner, 50 + index, 60 + index);
  }
  expect(rectSpy).not.toHaveBeenCalled();
  act(() => flushFrame());
  expect(rectSpy).toHaveBeenCalledTimes(1);
  expect(card.style.getPropertyValue('--sd-spot-x')).toBe(`${59 - 10}px`);
  expect(card.style.getPropertyValue('--sd-spot-y')).toBe(`${69 - 20}px`);
  expect(card.style.getPropertyValue('--sd-spot-on')).toBe('1');

  for (let index = 0; index < 6; index += 1) {
    move(inner, 100, 100);
    act(() => flushFrame(index));
  }
  expect(rectSpy).toHaveBeenCalledTimes(7);
});

it('pointerout 与滚动清理坐标，切换目标先清旧卡', () => {
  render(<Harness />);
  const card = screen.getByTestId('card');
  const inner = screen.getByTestId('card-inner');

  move(inner, 50, 60);
  act(() => flushFrame());
  expect(card.style.getPropertyValue('--sd-spot-on')).toBe('1');

  mouseOut(card, document.body);
  expect(card.style.getPropertyValue('--sd-spot-on')).toBe('0');
  expect(card.style.getPropertyValue('--sd-spot-x')).toBe('');
  expect(card.style.getPropertyValue('--sd-spot-y')).toBe('');

  move(inner, 50, 60);
  act(() => flushFrame());
  expect(card.style.getPropertyValue('--sd-spot-on')).toBe('1');
  act(() => {
    document.dispatchEvent(new Event('scroll'));
  });
  expect(card.style.getPropertyValue('--sd-spot-on')).toBe('0');
  expect(card.style.getPropertyValue('--sd-spot-x')).toBe('');

  move(inner, 50, 60);
  act(() => flushFrame());
  move(screen.getByTestId('plain'), 80, 90);
  expect(card.style.getPropertyValue('--sd-spot-on')).toBe('0');
  expect(card.style.getPropertyValue('--sd-spot-x')).toBe('');
});

it('卸载复位 data-sd-motion / data-sd-spotlight 并取消 rAF', () => {
  const view = render(<Harness />);
  move(screen.getByTestId('card-inner'), 50, 60);
  act(() => flushFrame());
  expect(rafCallbacks.size).toBe(0);

  view.unmount();
  expect(document.documentElement.dataset.sdMotion).toBe('static');
  expect(document.documentElement.dataset.sdSpotlight).toBe('off');
  expect(cancelFrame).not.toHaveBeenCalled();
});
