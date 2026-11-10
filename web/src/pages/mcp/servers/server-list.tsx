import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { PageHeader } from '@/components/common/page-header';
import { SearchInput } from '@/components/common/search-input';
import { Toolbar, ToolbarSpacer } from '@/components/common/toolbar';
import type { McpServer, McpServerListResponse } from '@/lib/api-types';
import { BuiltinServerCard, McpServerCard, type ServerCallbacks } from './server-cards';

interface ServerListToolbarProps {
  query: string;
  onQueryChange: (value: string) => void;
  pending: boolean;
  total: number;
  filtered: number;
}

function ServerListToolbar(props: ServerListToolbarProps) {
  return (
    <Toolbar className="mb-3">
      <SearchInput
        value={props.query}
        onChange={props.onQueryChange}
        placeholder="搜索 MCP 名称或 slug"
        label="搜索 MCP"
        debounceMs={200}
        className="max-w-[360px]"
      />
      <ToolbarSpacer />
      <span className="text-meta text-muted">
        {props.pending ? '—' : `共 ${props.total} 个 MCP（含内置）`}
        {props.query.trim() && !props.pending ? ` · 筛选出 ${props.filtered} 个` : ''}
      </span>
    </Toolbar>
  );
}

interface ServerGridProps {
  builtin: McpServer | undefined;
  visible: McpServer[];
  query: string;
  actions: ServerCallbacks;
  checking: (server: McpServer) => boolean;
  updating: (server: McpServer) => boolean;
  onCreate: () => void;
  onClearSearch: () => void;
}

function ServerGrid(props: ServerGridProps) {
  return (
    <>
      {props.builtin ? (
        <div className="mb-3">
          <BuiltinServerCard
            server={props.builtin}
            actions={props.actions}
            updating={props.updating(props.builtin)}
          />
        </div>
      ) : null}
      {props.visible.length ? (
        <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {props.visible.map((server) => (
            <McpServerCard
              key={server.id}
              server={server}
              actions={props.actions}
              checking={props.checking(server)}
              updating={props.updating(server)}
            />
          ))}
        </div>
      ) : (
        <EmptyState
          title={props.query.trim() ? '没有匹配的 MCP' : '还没有外部 MCP'}
          description={
            props.query.trim()
              ? '换一个名称或 slug 试试，内置 subdeck 卡片不受搜索影响。'
              : '新建 stdio 或 HTTP MCP 后即可检查工具、创建 Token 与导出配置。'
          }
          primary={
            props.query.trim() ? (
              <Button variant="secondary" onClick={props.onClearSearch}>
                清除搜索
              </Button>
            ) : (
              <Button variant="primary" onClick={props.onCreate}>
                新建 MCP
              </Button>
            )
          }
        />
      )}
    </>
  );
}

interface ServerListSectionProps {
  query: string;
  onQueryChange: (value: string) => void;
  data: McpServerListResponse | undefined;
  pending: boolean;
  error: unknown;
  builtin: McpServer | undefined;
  visible: McpServer[];
  total: number;
  actions: ServerCallbacks;
  checking: (server: McpServer) => boolean;
  updating: (server: McpServer) => boolean;
  onCreate: () => void;
  onRetry: () => void;
}

export function ServerListSection(props: ServerListSectionProps) {
  const warning =
    props.data?.warning ||
    (props.data?.publicUrlAvailable === false ? '对外地址未配置，公开链接使用相对路径' : '');
  return (
    <>
      <PageHeader
        index="01"
        eyebrow="MCP 服务"
        title="MCP 服务"
        description="维护 MCP 服务器、直连地址与访问 Token；内置 subdeck 端点固定置顶且只读。"
        actions={
          <Button variant="primary" onClick={props.onCreate}>
            <Plus aria-hidden className="size-3.5" />
            新建 MCP
          </Button>
        }
      />
      {warning ? (
        <p className="mb-3 rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-body text-warn">
          {warning}
        </p>
      ) : null}
      <ServerListToolbar
        query={props.query}
        onQueryChange={props.onQueryChange}
        pending={props.pending}
        total={props.total}
        filtered={props.visible.length}
      />
      {props.pending ? (
        <LoadingState variant="card" rows={4} />
      ) : props.error ? (
        <ErrorState error={props.error} onRetry={props.onRetry} />
      ) : (
        <ServerGrid
          builtin={props.builtin}
          visible={props.visible}
          query={props.query}
          actions={props.actions}
          checking={props.checking}
          updating={props.updating}
          onCreate={props.onCreate}
          onClearSearch={() => props.onQueryChange('')}
        />
      )}
    </>
  );
}
