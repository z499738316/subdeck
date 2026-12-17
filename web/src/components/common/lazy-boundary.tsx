import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useState,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from 'react';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

/*
 * W3-4/F16 懒加载公共件：loading 骨架 + 局部错误态（ErrorState compact + 重试/刷新）+ 重试重新 import。
 * 不打印堆栈/token/内部路径；错误不冒泡到路由级 ErrorBoundaryPage；重试通过重建 lazy 重新触发 import。
 * 生产代码只通过静态字面量 import() 加载同源 chunk，不使用 blob/eval/内联脚本。
 */
export type LazyLoader<P extends object> = () => Promise<{ default: ComponentType<P> }>;
export type DialogSize = 'sm' | 'md' | 'lg' | 'xl';

interface LazyState<P extends object> {
  attempt: number;
  Component: LazyExoticComponent<ComponentType<P>>;
}

export function useRetryableLazy<P extends object>(loader: LazyLoader<P>) {
  const [state, setState] = useState<LazyState<P>>(() => ({ attempt: 0, Component: lazy(loader) }));
  const retry = useCallback(() => {
    setState((prev) => ({ attempt: prev.attempt + 1, Component: lazy(loader) }));
  }, [loader]);
  return { Component: state.Component, attempt: state.attempt, retry };
}

interface LazyErrorBoundaryProps {
  fallback: ReactNode;
  children: ReactNode;
}

interface LazyErrorBoundaryState {
  failed: boolean;
}

class LazyErrorBoundary extends Component<LazyErrorBoundaryProps, LazyErrorBoundaryState> {
  state: LazyErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): LazyErrorBoundaryState {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function LazyLoadBoundary({
  loading,
  errorFallback,
  children,
}: {
  loading: ReactNode;
  errorFallback: ReactNode;
  children: ReactNode;
}) {
  return (
    <LazyErrorBoundary fallback={errorFallback}>
      <Suspense fallback={loading}>{children}</Suspense>
    </LazyErrorBoundary>
  );
}

export function reloadPage(): void {
  window.location.reload();
}

/** 同区域错误态：ErrorState compact 标题/说明 + 重试 /（可选）关闭 / 刷新页面。 */
export function LazyErrorPanel({
  title,
  message,
  onRetry,
  onClose,
  testId,
}: {
  title: string;
  message: string;
  onRetry: () => void;
  onClose?: () => void;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className="flex h-full min-h-0 w-full flex-col items-center justify-center gap-2 overflow-auto p-2"
    >
      <ErrorState
        compact
        title={title}
        message={message}
        onRetry={onRetry}
        retryTestId={testId ? `${testId}-retry` : undefined}
        className="w-full"
      />
      <div className="flex flex-wrap items-center justify-center gap-2">
        {onClose ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={onClose}
            data-testid={testId ? `${testId}-close` : undefined}
          >
            关闭
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          onClick={reloadPage}
          data-testid={testId ? `${testId}-reload` : undefined}
        >
          刷新页面
        </Button>
      </div>
    </div>
  );
}

/** 弹窗懒加载占位：固定最小高度 + 标题条骨架 + 表单骨架，role=status/aria-busy。 */
export function LazyDialogLoading({
  size = 'lg',
  className,
  onClose,
}: {
  size?: DialogSize;
  className?: string;
  onClose?: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose?.();
      }}
    >
      <DialogContent
        size={size}
        className={cn('min-h-[320px]', className)}
        data-testid="lazy-dialog-loading"
      >
        <DialogHeader>
          <DialogTitle className="sr-only">正在加载面板</DialogTitle>
          <DialogDescription className="sr-only">面板加载中</DialogDescription>
          <span aria-hidden className="sd-skeleton block h-5 w-40 rounded-xs bg-surface-active" />
        </DialogHeader>
        <DialogBody>
          <LoadingState variant="form" rows={4} label="正在加载面板" />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function LazyDialogError({
  title,
  message,
  onRetry,
  onClose,
  size,
  className,
}: {
  title: string;
  message: string;
  onRetry: () => void;
  onClose?: () => void;
  size: DialogSize;
  className?: string;
}) {
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose?.();
      }}
    >
      <DialogContent
        size={size}
        hideClose
        className={cn('min-h-[320px]', className)}
        data-testid="lazy-dialog-error"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{message}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex items-center justify-center">
          <LazyErrorPanel
            title={title}
            message={message}
            onRetry={onRetry}
            onClose={onClose}
            testId="lazy-dialog-error-panel"
          />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

export interface LazyNamedDialogProps<P extends object> {
  open: boolean;
  loader: LazyLoader<P>;
  render: (Component: ComponentType<P>) => ReactNode;
  onClose?: () => void;
  size?: DialogSize;
  className?: string;
  errorTitle?: string;
  errorMessage?: string;
}

/** 弹窗 chunk 懒加载包装：打开才加载；关闭后卸载内部状态，再次打开重新 import。 */
export function LazyNamedDialog<P extends object>(props: LazyNamedDialogProps<P>) {
  if (!props.open) return null;
  return <LazyNamedDialogInner {...props} />;
}

function LazyNamedDialogInner<P extends object>({
  loader,
  render,
  onClose,
  size = 'lg',
  className,
  errorTitle = '面板加载失败',
  errorMessage = '面板暂时无法加载，其他页面内容不受影响。',
}: LazyNamedDialogProps<P>) {
  const { Component, attempt, retry } = useRetryableLazy(loader);
  const loading = <LazyDialogLoading size={size} className={className} onClose={onClose} />;
  const errorFallback = (
    <LazyDialogError
      title={errorTitle}
      message={errorMessage}
      onRetry={retry}
      onClose={onClose}
      size={size}
      className={className}
    />
  );
  return (
    <LazyLoadBoundary key={attempt} loading={loading} errorFallback={errorFallback}>
      {render(Component)}
    </LazyLoadBoundary>
  );
}
