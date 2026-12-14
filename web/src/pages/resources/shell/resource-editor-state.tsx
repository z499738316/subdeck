import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/common/loading-state';
import { ErrorState } from '@/components/common/error-state';
import { shouldInterceptBackClick } from '@/components/common/page-header-model';
import { useEditorBack } from '@/app/use-editor-back';

/**
 * 1b 编辑器加载/错误态（02-ui §3.1.3）：页头骨架 + 分区骨架，不是空白页；
 * 错误态提供重试与返回控件，位置与页面编辑器一致。
 */
export function ResourceEditorLoading({
  label = '正在加载资源',
  variant = 'page',
}: {
  label?: string;
  variant?: 'page' | 'sheet';
}) {
  return (
    <div
      className="flex flex-col gap-3"
      role="status"
      aria-busy="true"
      aria-label={label}
      data-testid="editor-loading"
    >
      {variant === 'page' ? <LoadingState variant="line" /> : null}
      <LoadingState variant="form" rows={4} />
      {variant === 'page' ? <LoadingState variant="table" rows={6} /> : null}
    </div>
  );
}

/**
 * 错误态返回控件（02-ui §4.3）：与页面编辑器页头同款的 40×40 图标按钮。
 * `to` 始终是静态 fallback；只有存在合法来路时才 preventDefault() + POP 返回（R1）。
 */
export function EditorErrorBackLink({ fallback, label }: { fallback: string; label: string }) {
  const back = useEditorBack(fallback);
  return (
    <Button asChild variant="ghost" size="sm" className="h-10 w-10 px-0">
      <Link
        to={fallback}
        aria-label={label}
        data-testid="action-back"
        onClick={(event) => {
          if (!shouldInterceptBackClick(event)) return;
          event.preventDefault();
          back.go();
        }}
      >
        <ArrowLeft aria-hidden className="size-4" />
        <span className="max-lg:sr-only">返回</span>
      </Link>
    </Button>
  );
}

export function ResourceEditorErrorState({
  title = '资源读取失败',
  error,
  message,
  onRetry,
  retryLabel = '重试',
  back,
}: {
  title?: string;
  error?: unknown;
  message?: string;
  onRetry: () => void;
  retryLabel?: string;
  /** 返回控件槽位（资源/AI/订阅传图标按钮，整包/MCP 传文字链接）。 */
  back?: ReactNode;
}) {
  return (
    <div data-testid="editor-error">
      {back ? <div className="pt-2">{back}</div> : null}
      <ErrorState
        title={title}
        error={error}
        message={message}
        onRetry={onRetry}
        retryLabel={retryLabel}
        className="my-8"
      />
    </div>
  );
}
