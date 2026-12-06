import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, RefreshCw, Server, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatStrip } from '@/components/common/page-toolbar';
import { ResourceTypeNav } from '@/components/common/resource-type-nav';
import { SearchInput } from '@/components/common/search-input';
import type { useResourcePageData } from '@/pages/resources/list/use-resource-page-data';
import type { ResourcePageParams } from '@/pages/resources/list/use-resources-page';
import { ResourceCreateAction } from '@/pages/resources/list/resource-create-action';
import { ResourceListShell } from '@/pages/resources/list/resource-list-shell';
import { McpNotifyHint } from './mcp-notify-hint';
import { McpResourcesDialogs } from './mcp-resources-dialogs';
import { ServerListSection } from './server-list';
import { pendingFor, useMcpResourcesController } from './use-mcp-resources-controller';

type ResourcePageData = ReturnType<typeof useResourcePageData>;

function mcpToolCount(controller: ReturnType<typeof useMcpResourcesController>): number {
  const total = (server: { toolCount?: number; totalToolCount?: number }) =>
    Number(server.totalToolCount ?? server.toolCount ?? 0);
  return (
    (controller.builtin ? total(controller.builtin) : 0) +
    controller.external.reduce((sum, server) => sum + total(server), 0)
  );
}

function mcpStatItems(controller: ReturnType<typeof useMcpResourcesController>) {
  const pending = controller.serversQuery.isPending;
  const error = controller.serversQuery.isError;
  const value = (count: number) => (pending || error ? '—' : count);
  const hint = pending ? '加载中' : error ? 'MCP 不可用' : undefined;
  return [
    { key: 'mcp-servers', label: '服务', icon: Server, value: value(controller.total), hint },
    {
      key: 'mcp-enabled',
      label: '启用',
      icon: CheckCircle2,
      tone: 'success' as const,
      value: value(
        controller.external.filter((server) => server.enabled).length +
          (controller.builtin?.enabled ? 1 : 0),
      ),
      hint,
    },
    {
      key: 'mcp-builtin',
      label: '内置',
      icon: Server,
      value: value(controller.builtin ? 1 : 0),
      hint,
    },
    {
      key: 'mcp-tools',
      label: '工具',
      icon: Wrench,
      value: value(mcpToolCount(controller)),
      hint,
    },
  ];
}

function McpSearchRow({
  params,
  controller,
}: {
  params: ResourcePageParams;
  controller: ReturnType<typeof useMcpResourcesController>;
}) {
  const { serversQuery, total, visible } = controller;
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <SearchInput
        id="mcp-search"
        value={params.query}
        onChange={params.setQuery}
        debounceMs={200}
        placeholder="搜索 MCP 名称或标识"
        label="搜索 MCP"
        className="max-w-[380px]"
      />
      <span className="text-meta text-muted" aria-live="polite">
        {serversQuery.isPending
          ? '加载中…'
          : params.query.trim()
            ? `共 ${total} 个 MCP（含内置） · 筛选出 ${visible.length} 个`
            : `共 ${total} 个 MCP（含内置）`}
      </span>
      <div className="ml-auto flex flex-wrap items-center gap-2 max-md:w-full max-md:justify-end">
        <Button
          variant="ghost"
          size="icon-lg"
          loading={serversQuery.isFetching}
          aria-label="刷新"
          title="刷新"
          onClick={() => void serversQuery.refetch()}
          data-testid="action-refresh-toolbar"
        >
          {serversQuery.isFetching ? null : <RefreshCw aria-hidden className="size-4" />}
        </Button>
        <ResourceCreateAction onClick={() => controller.openEditor(null)} label="新建 MCP 服务" />
      </div>
    </div>
  );
}

/** 资源类型选择器选「MCP」后跳转 `?new=1`：打开创建并清理参数（不留在 URL）。 */
function useOpenFromQuery(open: () => void) {
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get('new') === '1';
  useEffect(() => {
    if (!requested) return;
    open();
    const next = new URLSearchParams(searchParams);
    next.delete('new');
    setSearchParams(next, { replace: true });
    // 仅在 new=1 出现时触发一次；open 为稳定的 setter 组合。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requested]);
}

/**
 * `#/mcp` 的资源配置页内子视图：PageHero + 统计 + 类型标签 + 筛选卡 + MCP 卡片栅格，
 * 内容仍是既有 MCP 卡片与操作；不再是独立页面。
 */
export function McpResourcesView({
  params,
  data,
}: {
  params: ResourcePageParams;
  data: ResourcePageData;
}) {
  const controller = useMcpResourcesController(params, data);
  const { builtin, external, serversQuery } = controller;
  useOpenFromQuery(() => controller.openEditor(null));
  return (
    <div className="flex flex-col" data-testid="page-mcp">
      <ResourceListShell
        testId="mcp-servers-view"
        title="MCP 服务"
        stats={<StatStrip items={mcpStatItems(controller)} />}
        nav={<ResourceTypeNav active="mcp" counts={data.counts} />}
        toolbarFill
        toolbar={<McpSearchRow params={params} controller={controller} />}
      >
        <McpNotifyHint visible={serversQuery.isSuccess && external.length > 0} />
        <ServerListSection
          query={params.query}
          onQueryChange={params.setQuery}
          data={serversQuery.data}
          pending={serversQuery.isPending}
          error={serversQuery.isError && !serversQuery.data ? serversQuery.error : null}
          refreshFailed={Boolean(serversQuery.data) && serversQuery.isError}
          builtin={builtin}
          visible={controller.visible}
          actions={controller.actions}
          checking={(server) => pendingFor(controller.checkMutation, server)}
          updating={(server) => pendingFor(controller.updateMutation, server)}
          feedback={controller.feedback}
          onDismissFeedback={controller.dismissFeedback}
          onRetry={() => void serversQuery.refetch()}
        />
      </ResourceListShell>
      <McpResourcesDialogs controller={controller} />
    </div>
  );
}
