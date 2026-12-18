import { useEffect, useRef, type RefObject } from 'react';
import { Puzzle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { InlineError } from '@/components/common/inline-error';
import { LoadingState } from '@/components/common/loading-state';
import { SectionPanel } from '@/components/common/section-panel';
import { StatusChip } from '@/components/common/status-chip';
import { Button } from '@/components/ui/button';
import type { PluginSummary } from '@/lib/contracts/generated';
import { errorMessage } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { PLUGIN_MAX_COUNT, errorCategoryLabel, pluginStatusOf } from './plugin-model';
import { usePluginsList } from './use-plugins';

const LIMIT_TEXT = '达到 20 个插件上限；卸载不用的插件后再安装。';
const LIST_INTRO = [
  '插件运行在受限隔离环境，仅改写绑定规则聚合的公开输出；每个规则聚合最多绑定一个插件。',
  '官方示例仅对纯文本代理规则（proxy-list + text/plain）追加示例规则；YAML、sing-box、AdGuard、Legado 原样返回。用法见文档「插件」。',
];

export type PluginListFocus = { kind: 'link'; id: string } | { kind: 'title' } | null;

function PluginRowMeta({ item }: { item: PluginSummary }) {
  const noEffect = item.enabled && item.boundCount === 0;
  const lastError = item.lastError
    ? `${errorCategoryLabel(item.lastError.category)} · ${formatDateTime(item.lastError.at)}`
    : '—';
  return (
    <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-meta">
      <div className="flex min-w-0 gap-1">
        <dt className="text-dim">ID</dt>
        <dd className="break-all font-mono text-text-soft">{item.id}</dd>
      </div>
      <div className="flex gap-1">
        <dt className="text-dim">版本</dt>
        <dd className="font-mono text-text-soft">v{item.version}</dd>
      </div>
      <div className="flex gap-1">
        <dt className="text-dim">扩展点</dt>
        <dd className="text-text-soft" title="rules.output.transform">
          规则输出转换
        </dd>
      </div>
      <div className="flex gap-1">
        <dt className="text-dim">绑定</dt>
        <dd className={noEffect ? 'text-warn' : 'text-text-soft'}>
          {noEffect ? '0 · 无公开效果' : item.boundCount}
        </dd>
      </div>
      <div className="flex min-w-0 gap-1">
        <dt className="text-dim">最近错误</dt>
        <dd className={item.lastError ? 'break-all text-warn' : 'text-text-soft'}>{lastError}</dd>
      </div>
      <div className="flex gap-1">
        <dt className="text-dim">更新时间</dt>
        <dd className="whitespace-nowrap text-text-soft">{formatDateTime(item.updatedAt)}</dd>
      </div>
    </dl>
  );
}

function PluginRow({
  item,
  onDetailClick,
}: {
  item: PluginSummary;
  onDetailClick?: (id: string) => void;
}) {
  const status = pluginStatusOf(item);
  return (
    <li
      data-testid={`plugin-row-${item.id}`}
      className="border-b border-border-soft px-4 py-3 last:border-b-0"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="min-w-0 flex-1 truncate text-body font-semibold text-text"
          title={item.name}
        >
          {item.name}
        </span>
        <StatusChip tone={status.tone} title={status.title} testId={`plugin-status-${item.id}`}>
          {status.label}
        </StatusChip>
        <Button asChild variant="ghost" size="sm" className="ml-auto shrink-0">
          <Link
            to={`/settings?section=plugins&plugin=${encodeURIComponent(item.id)}`}
            aria-label={`查看插件「${item.name}」详情`}
            data-testid={`plugin-detail-link-${item.id}`}
            onClick={(event) => {
              if (
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              ) {
                return;
              }
              onDetailClick?.(item.id);
            }}
          >
            详情
          </Link>
        </Button>
      </div>
      <PluginRowMeta item={item} />
    </li>
  );
}

function PluginPanelActions({
  reachedLimit,
  onInstall,
  onInstallOfficial,
}: {
  reachedLimit: boolean;
  onInstall: () => void;
  onInstallOfficial: () => void;
}) {
  return (
    <>
      <Button
        type="button"
        variant="primary"
        size="sm"
        disabled={reachedLimit}
        title={reachedLimit ? LIMIT_TEXT : undefined}
        onClick={onInstall}
        data-testid="action-install-plugin"
      >
        安装插件
      </Button>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={reachedLimit}
        title={reachedLimit ? LIMIT_TEXT : undefined}
        onClick={onInstallOfficial}
        data-testid="action-install-official-example"
      >
        安装官方示例
      </Button>
    </>
  );
}

function PluginListBody({
  query,
  onDetailClick,
}: {
  query: ReturnType<typeof usePluginsList>;
  onDetailClick?: (id: string) => void;
}) {
  if (query.isPending) {
    return <LoadingState variant="table" rows={4} label="正在读取插件" />;
  }
  if (query.isError && !query.data) {
    return (
      <ErrorState
        compact
        title="插件读取失败"
        message={errorMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const items = query.data?.data ?? [];
  if (items.length === 0) {
    return (
      <EmptyState
        compact
        testId="plugin-empty-state"
        icon={<Puzzle aria-hidden className="size-5" />}
        title="没有插件"
        description="安装单文件 JSON 包，为规则聚合的公开输出做文本转换。用右上角「安装插件」或「安装官方示例」开始。"
      />
    );
  }
  return (
    <ul
      aria-label="插件列表"
      data-testid="plugin-list"
      className="rounded-lg border border-border-soft bg-surface"
    >
      {items.map((item) => (
        <PluginRow key={item.id} item={item} onDetailClick={onDetailClick} />
      ))}
    </ul>
  );
}

function PluginListIntro({ showLimit }: { showLimit: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      {LIST_INTRO.map((line) => (
        <p key={line} className="text-meta text-muted">
          {line}
        </p>
      ))}
      {showLimit ? (
        <p role="status" className="text-meta text-warn">
          {LIMIT_TEXT}
        </p>
      ) : null}
    </div>
  );
}

function useListFocus(
  rootRef: RefObject<HTMLDivElement | null>,
  pendingFocus: PluginListFocus,
  items: PluginSummary[] | undefined,
  onFocusHandled: () => void,
) {
  useEffect(() => {
    if (!pendingFocus || !items) return;
    const root = rootRef.current;
    let target: HTMLElement | null = null;
    if (pendingFocus.kind === 'link') {
      target =
        root?.querySelector<HTMLElement>(`[data-testid="plugin-detail-link-${pendingFocus.id}"]`) ??
        null;
    }
    if (!target) {
      const heading = root?.querySelector<HTMLElement>('[data-testid="panel-plugins"] h2');
      if (heading) {
        heading.tabIndex = -1;
        target = heading;
      }
    }
    target?.focus();
    onFocusHandled();
  }, [pendingFocus, items, onFocusHandled, rootRef]);
}

export function PluginList({
  onInstall,
  onInstallOfficial,
  onDetailClick,
  pendingFocus,
  onFocusHandled,
}: {
  onInstall: () => void;
  onInstallOfficial: () => void;
  onDetailClick?: (id: string) => void;
  pendingFocus: PluginListFocus;
  onFocusHandled: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const query = usePluginsList();
  const items = query.data?.data;
  const reachedLimit = items !== undefined && items.length >= PLUGIN_MAX_COUNT;
  useListFocus(rootRef, pendingFocus, items, onFocusHandled);

  return (
    <div ref={rootRef} data-testid="section-plugins" className="flex flex-col gap-4">
      <SectionPanel
        title="插件"
        meta={items ? `${items.length}/${PLUGIN_MAX_COUNT}` : `—/${PLUGIN_MAX_COUNT}`}
        actions={
          <PluginPanelActions
            reachedLimit={reachedLimit}
            onInstall={onInstall}
            onInstallOfficial={onInstallOfficial}
          />
        }
        data-testid="panel-plugins"
      >
        <div className="flex flex-col gap-3">
          <PluginListIntro showLimit={reachedLimit} />
          {query.isError && query.data ? (
            <InlineError
              testId="plugin-list-inline-error"
              message="插件列表刷新失败，显示上次数据"
              onRetry={() => void query.refetch()}
            />
          ) : null}
          <PluginListBody query={query} onDetailClick={onDetailClick} />
        </div>
      </SectionPanel>
    </div>
  );
}
