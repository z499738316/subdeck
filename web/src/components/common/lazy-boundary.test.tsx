import { useState, type ComponentType } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  LazyErrorPanel,
  LazyLoadBoundary,
  LazyNamedDialog,
  useRetryableLazy,
} from './lazy-boundary';

interface FakeProps {
  label?: string;
  title?: string;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function PanelHarness({
  loader,
  onClose,
}: {
  loader: () => Promise<{ default: ComponentType<FakeProps> }>;
  onClose?: () => void;
}) {
  const { Component, attempt, retry } = useRetryableLazy(loader);
  return (
    <LazyLoadBoundary
      key={attempt}
      loading={<div role="status">加载中</div>}
      errorFallback={
        <LazyErrorPanel
          title="面板加载失败"
          message="面板暂时无法加载，其他页面内容不受影响。"
          onRetry={retry}
          onClose={onClose}
          testId="panel-error"
        />
      }
    >
      <Component label="已加载" />
    </LazyLoadBoundary>
  );
}

function makeLoader(result: () => Promise<{ default: ComponentType<FakeProps> }>) {
  const loader = vi.fn(result);
  return loader;
}

describe('LazyLoadBoundary 与 useRetryableLazy', () => {
  it('挂起时显示加载占位，完成后替换为真实组件', async () => {
    const pending = deferred<{ default: ComponentType<FakeProps> }>();
    const loader = makeLoader(() => pending.promise);
    render(<PanelHarness loader={loader} />);
    expect(screen.getByRole('status')).toHaveTextContent('加载中');
    await act(async () => {
      pending.resolve({ default: ({ label }) => <div data-testid="panel-loaded">{label}</div> });
    });
    expect(await screen.findByTestId('panel-loaded')).toHaveTextContent('已加载');
  });

  it('import reject 显示 ErrorState 错误态，重试重新调用 loader 并恢复', async () => {
    const loader = makeLoader(async () => {
      if (loader.mock.calls.length === 1) throw new Error('chunk-load-failed');
      return { default: ({ label }: FakeProps) => <div data-testid="panel-loaded">{label}</div> };
    });
    render(<PanelHarness loader={loader} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('面板加载失败');
    expect(alert).toHaveTextContent('面板暂时无法加载，其他页面内容不受影响。');
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByTestId('panel-loaded')).toBeInTheDocument();
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('重试再次失败时保持错误态，不白屏也不产生未处理异常', async () => {
    const loader = makeLoader(async () => {
      throw new Error('chunk-load-failed');
    });
    render(<PanelHarness loader={loader} />);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('面板加载失败');
    expect(loader).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('panel-error')).toBeInTheDocument();
  });
});

function DialogHarness({
  loader,
  onClose = () => undefined,
}: {
  loader: () => Promise<{ default: ComponentType<FakeProps> }>;
  onClose?: () => void;
}) {
  return (
    <LazyNamedDialog
      open
      loader={loader}
      size="lg"
      className="max-w-[640px]"
      onClose={onClose}
      render={(Dialog) => <Dialog title="真实面板" />}
    />
  );
}

describe('LazyNamedDialog 弹窗懒加载', () => {
  it('加载中显示固定尺寸面板骨架与 role=status，可关闭不残留', async () => {
    const pending = deferred<{ default: ComponentType<FakeProps> }>();
    const onClose = vi.fn();
    const loader = makeLoader(() => pending.promise);
    render(<DialogHarness loader={loader} onClose={onClose} />);
    const panel = screen.getByTestId('lazy-dialog-loading');
    expect(panel.className).toContain('min-h-[320px]');
    expect(panel.querySelectorAll('.sd-skeleton').length).toBeGreaterThan(0);
    const status = screen.getByRole('status', { name: '正在加载面板' });
    expect(status).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ default: ({ title }) => <div data-testid="dialog-real">{title}</div> });
    });
  });

  it('chunk 失败显示面板加载失败错误态，重试恢复真实面板', async () => {
    const onClose = vi.fn();
    const loader = makeLoader(async () => {
      if (loader.mock.calls.length === 1) throw new Error('dialog-chunk-failed');
      return {
        default: (props: FakeProps) => <div data-testid="dialog-real">{props.title}</div>,
      };
    });
    render(<DialogHarness loader={loader} onClose={onClose} />);
    const panel = await screen.findByRole('alert');
    expect(panel).toHaveTextContent('面板加载失败');
    expect(panel).toHaveTextContent('面板暂时无法加载，其他页面内容不受影响。');
    expect(screen.getByTestId('lazy-dialog-error-panel-close')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('lazy-dialog-error-panel-retry'));
    expect(await screen.findByTestId('dialog-real')).toHaveTextContent('真实面板');
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('错误态点击关闭后卸载面板，不残留遮罩或内容', async () => {
    function ClosingDialog() {
      const [open, setOpen] = useState(true);
      return (
        <LazyNamedDialog
          open={open}
          loader={makeLoader(async () => {
            throw new Error('dialog-chunk-failed');
          })}
          onClose={() => setOpen(false)}
          render={(Dialog) => <Dialog title="真实面板" />}
        />
      );
    }
    render(<ClosingDialog />);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByTestId('lazy-dialog-error-panel-close'));
    expect(screen.queryByTestId('lazy-dialog-error')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
