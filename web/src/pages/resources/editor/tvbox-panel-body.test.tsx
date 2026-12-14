import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TvboxRun, TvboxSummary } from './tvbox/types';
import { TvboxPanelBody } from './tvbox/tvbox-panel-body';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const activeRun: TvboxRun = {
  runId: 'run-1',
  scopeMode: 'selected',
  scopeNames: ['演示'],
  total: 10,
  checked: 4,
  startedAt: '2026-01-01T00:00:00.000Z',
};

function summary(partial: Partial<TvboxSummary> = {}): TvboxSummary {
  return { passed: 3, suspect: 1, unknown: 2, unchecked: 4, ...partial };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(element: ReactElement) {
  act(() => root.render(element));
}

function click(element: Element) {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

describe('TvboxPanelBody', () => {
  it('渲染统计、当前批次与取消入口', () => {
    const onCancel = vi.fn();
    render(
      <TvboxPanelBody
        summary={summary({ activeRun })}
        onCancel={onCancel}
        onOpenDetail={vi.fn()}
      />,
    );
    expect(container.textContent).toContain('通过 3');
    expect(container.textContent).toContain('4/10');
    expect(container.textContent).toContain('演示（1 个）');
    const cancel = container.querySelector('[data-testid="action-cancel-tvbox-check"]');
    expect(cancel).not.toBeNull();
    click(cancel as Element);
    expect(onCancel).toHaveBeenCalledWith(activeRun);
  });

  it('无批次时提示可先体检，并展示解析失败数', () => {
    render(
      <TvboxPanelBody
        summary={summary({ lastCheckedAt: '2026-01-01T00:00:00.000Z', parseErrors: [{}, {}] })}
        onCancel={vi.fn()}
        onOpenDetail={vi.fn()}
      />,
    );
    expect(container.textContent).toContain('尚未运行体检；可先点「立即体检」。');
    expect(container.textContent).toContain('2 个资源无法解析，已跳过');
    expect(container.querySelector('[data-testid="action-cancel-tvbox-check"]')).toBeNull();
  });

  it('最近批次详情可打开', () => {
    const onOpenDetail = vi.fn();
    render(
      <TvboxPanelBody
        summary={summary({ lastRun: { runId: 'run-2', finished: true, passed: 5, suspect: 1 } })}
        onCancel={vi.fn()}
        onOpenDetail={onOpenDetail}
      />,
    );
    const detail = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('查看详情'),
    );
    expect(detail).toBeDefined();
    click(detail as Element);
    expect(onOpenDetail).toHaveBeenCalledWith('run-2');
  });
});
