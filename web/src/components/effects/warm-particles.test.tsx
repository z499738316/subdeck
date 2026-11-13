import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const scene = vi.hoisted(() => ({ enabled: true, hidden: false }));

vi.mock('./use-scene-effects', () => ({
  useSceneEffects: () => ({
    theme: 'light',
    isDesktop: true,
    lowEnd: false,
    enabled: scene.enabled,
  }),
  useDocumentHidden: () => scene.hidden,
}));

import { WarmParticles } from './warm-particles';

interface FakeContext {
  fillStyle: string;
  globalAlpha: number;
  clearRect: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  scale: ReturnType<typeof vi.fn>;
  beginPath: ReturnType<typeof vi.fn>;
  arc: ReturnType<typeof vi.fn>;
  fill: ReturnType<typeof vi.fn>;
}

let context: FakeContext;
let randomSpy: MockInstance<() => number>;
let styleGet: MockInstance<(property: string) => string>;
let rafCallbacks: Map<number, FrameRequestCallback>;
let nextFrameId: number;
let requestFrame: ReturnType<typeof vi.fn>;
let cancelFrame: ReturnType<typeof vi.fn>;
let resizeCallback: ResizeObserverCallback | null;
let disconnected: boolean;
let hostRect: { width: number; height: number };
let hidden = false;
const hiddenDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');

function flushFrame(time: number): void {
  const callbacks = [...rafCallbacks.values()];
  rafCallbacks.clear();
  for (const callback of callbacks) callback(time);
}

function triggerResize(): void {
  if (!resizeCallback) throw new Error('未注册 ResizeObserver');
  resizeCallback([], {} as ResizeObserver);
}

function stubHiddenState(): void {
  scene.enabled = true;
  scene.hidden = false;
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  hostRect = { width: 600, height: 300 };
}

function stubCanvasContext(): void {
  randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
  context = {
    fillStyle: '',
    globalAlpha: 1,
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => context as unknown as CanvasRenderingContext2D,
  );
  styleGet = vi.fn((property: string) => (property === '--sd-particle' ? 'rgb(1, 2, 3)' : ''));
  vi.spyOn(window, 'getComputedStyle').mockImplementation(
    () =>
      ({
        getPropertyValue: styleGet,
      }) as unknown as CSSStyleDeclaration,
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        width: hostRect.width,
        height: hostRect.height,
        top: 0,
        left: 0,
        right: hostRect.width,
        bottom: hostRect.height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  );
}

function stubObservers(): void {
  resizeCallback = null;
  disconnected = false;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {
        disconnected = true;
      }
    },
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
}

beforeEach(() => {
  stubHiddenState();
  stubCanvasContext();
  stubObservers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (hiddenDescriptor) {
    Object.defineProperty(document, 'hidden', hiddenDescriptor);
  } else {
    delete (document as { hidden?: boolean }).hidden;
  }
});

function renderParticles() {
  return render(<WarmParticles />);
}

describe('WarmParticles resize 生命周期', () => {
  it('resize 只调整 backing store，不重建粒子；亚像素变化不重写 canvas', () => {
    renderParticles();
    const canvas = screen.getByTestId('warm-particles') as HTMLCanvasElement;
    const created = randomSpy.mock.calls.length;
    expect(created).toBe(48 * 7);
    expect(canvas.width).toBe(600);
    expect(canvas.height).toBe(300);

    act(() => flushFrame(200));
    expect(context.fill).toHaveBeenCalled();
    expect(context.fillStyle).toBe('rgb(1, 2, 3)');
    expect(styleGet).toHaveBeenCalledWith('--sd-particle');
    expect(styleGet).not.toHaveBeenCalledWith('--color-particle');

    hostRect = { width: 800, height: 400 };
    act(() => triggerResize());
    expect(canvas.width).toBe(800);
    expect(canvas.height).toBe(400);
    expect(randomSpy.mock.calls.length).toBe(created);

    const fillsBefore = context.fill.mock.calls.length;
    act(() => flushFrame(240));
    expect(context.fill.mock.calls.length).toBeGreaterThan(fillsBefore);

    hostRect = { width: 800.4, height: 400.2 };
    act(() => triggerResize());
    expect(canvas.width).toBe(800);
    expect(canvas.height).toBe(400);
    expect(randomSpy.mock.calls.length).toBe(created);
  });
});

describe('WarmParticles visibilitychange', () => {
  it('隐藏时取消 rAF 且不再排队，恢复后只保留一个循环', () => {
    const view = renderParticles();
    expect(rafCallbacks.size).toBe(1);

    act(() => flushFrame(200));
    expect(rafCallbacks.size).toBe(1);

    for (let round = 0; round < 3; round += 1) {
      hidden = true;
      scene.hidden = true;
      act(() => view.rerender(<WarmParticles />));
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(cancelFrame).toHaveBeenCalled();
      expect(rafCallbacks.size).toBe(0);
      expect(document.querySelector('.sd-particles')?.getAttribute('data-sd-particle-state')).toBe(
        'paused',
      );

      hidden = false;
      scene.hidden = false;
      act(() => view.rerender(<WarmParticles />));
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(rafCallbacks.size).toBe(1);
      expect(requestFrame.mock.calls.length).toBeGreaterThan(round + 1);
    }
  });
});

describe('WarmParticles 卸载', () => {
  it('断开 observer、取消 rAF 并清空调度', () => {
    const view = renderParticles();
    expect(rafCallbacks.size).toBe(1);
    view.unmount();
    expect(disconnected).toBe(true);
    expect(cancelFrame).toHaveBeenCalled();
    expect(rafCallbacks.size).toBe(0);
  });
});
