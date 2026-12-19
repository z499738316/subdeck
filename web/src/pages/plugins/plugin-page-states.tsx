import { AlertTriangle, CircleStop, Loader2, Puzzle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { formatRelative } from '@/lib/format';
import { errorLabel, stageLabel } from './plugin-ui-model';

function ManageLink() {
  return (
    <Button asChild variant="secondary" size="md">
      <Link to="/plugins">去插件管理</Link>
    </Button>
  );
}

export function PluginPageLoading() {
  return (
    <div
      role="status"
      data-testid="plugin-page-loading"
      className="flex min-h-0 flex-1 items-center justify-center gap-2 p-4 text-body text-muted"
    >
      <Loader2 aria-hidden className="size-4 animate-spin text-accent" />
      正在读取插件…
    </div>
  );
}

export function PluginPageMissing() {
  return (
    <div
      data-testid="plugin-page-missing"
      className="flex min-h-0 flex-1 items-center justify-center p-2 md:p-4"
    >
      <EmptyState
        icon={<Puzzle className="size-7" />}
        title="未找到插件"
        description="该插件可能已被卸载，或链接中的 ID 有误。"
        primary={<ManageLink />}
      />
    </div>
  );
}

export function PluginPageDisabled() {
  return (
    <div
      data-testid="plugin-page-disabled"
      className="flex min-h-0 flex-1 items-center justify-center p-2 md:p-4"
    >
      <EmptyState
        icon={<Puzzle className="size-7" />}
        title="插件已禁用"
        description="启用后菜单与页面恢复可用；配置与数据保留。"
        primary={<ManageLink />}
      />
    </div>
  );
}

export function PluginPageStopped() {
  return (
    <div
      data-testid="plugin-page-stopped"
      className="flex min-h-0 flex-1 items-center justify-center p-2 md:p-4"
    >
      <EmptyState
        icon={<CircleStop className="size-7" />}
        title="插件已停止"
        description="启动插件后可打开插件页面。"
        primary={<ManageLink />}
      />
    </div>
  );
}

export function PluginPageNoUi() {
  return (
    <div
      data-testid="plugin-page-no-ui"
      className="flex min-h-0 flex-1 items-center justify-center p-2 md:p-4"
    >
      <EmptyState
        icon={<Puzzle className="size-7" />}
        title="该插件没有页面"
        description="插件正在运行，但没有声明页面入口。"
        primary={<ManageLink />}
      />
    </div>
  );
}

export function PluginPageTransition({
  status,
  operation,
}: {
  status: string;
  operation?: string | null;
}) {
  const title = status === 'starting' ? '启动中…' : status === 'stopping' ? '停止中…' : '更新中…';
  const stage = operation ? `更新中 · ${stageLabel(operation)}` : '状态会自动刷新';
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="plugin-page-transition"
      className="flex min-h-0 flex-1 items-center justify-center p-2 md:p-4"
    >
      <EmptyState
        icon={<Loader2 className="size-7 animate-spin" />}
        title={title}
        description={`${stage}；状态会自动刷新。`}
        primary={<ManageLink />}
      />
    </div>
  );
}

export function PluginPageError({
  error,
  onRetry,
}: {
  error: { category: string; at: string; message: string } | null;
  onRetry?: () => void;
}) {
  const summary = error
    ? `${errorLabel(error.category)} · ${formatRelative(error.at)}${error.message ? ` · ${error.message}` : ''}`
    : '插件运行异常';
  return (
    <div
      data-testid="plugin-page-error"
      className="flex min-h-0 flex-1 items-center justify-center p-2 md:p-4"
    >
      <EmptyState
        icon={<AlertTriangle className="size-7" />}
        title="插件运行异常"
        description={`${summary}。可在插件管理中查看日志或重启。`}
        primary={<ManageLink />}
        secondary={
          onRetry ? (
            <Button variant="secondary" size="md" onClick={onRetry}>
              重试
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}

export function PluginPageDetailError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div
      data-testid="plugin-page-error"
      className="flex min-h-0 flex-1 items-center justify-center p-2 md:p-4"
    >
      <EmptyState
        icon={<AlertTriangle className="size-7" />}
        title="插件信息读取失败"
        description={message}
        primary={
          <Button variant="secondary" size="md" onClick={onRetry}>
            重试
          </Button>
        }
        secondary={<ManageLink />}
      />
    </div>
  );
}

export function PluginFrameFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      data-testid="plugin-frame-failed"
      className="flex min-h-0 flex-1 items-center justify-center p-2 md:p-4"
    >
      <EmptyState
        icon={<AlertTriangle className="size-7" />}
        title="插件页面加载失败"
        description="无法加载插件页面资源；请检查插件目录或查看日志。"
        primary={
          <Button variant="primary" size="md" onClick={onRetry}>
            重试
          </Button>
        }
        secondary={<ManageLink />}
      />
    </div>
  );
}
