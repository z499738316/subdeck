import type { CSSProperties } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SearchInput } from '@/components/common/search-input';
import { Toolbar, ToolbarSpacer } from '@/components/common/toolbar';
import { WarmParticles } from '@/components/effects/warm-particles';
import { useIsExpanded } from '@/hooks/use-ui';
import type { McpServer, McpServerListResponse } from '@/lib/api-types';
import { warningText } from '@/lib/warning-text';
import { BuiltinServerCard, McpServerCard, type ServerCallbacks } from './server-cards';

interface ServerListToolbarProps {
  query: string;
  onQueryChange: (value: string) => void;
  pending: boolean;
  total: number;
  filtered: number;
}

export function ServerListToolbar(props: ServerListToolbarProps) {
  return (
    <Toolbar className="mt-2">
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

/* 5/4/3 斜向节奏（02-ui §2.3）：i % 6 = 0→5、1→4、2→3、3→3、4→5、5→4。 */
const EXTERNAL_SPANS = [
  'xl:col-span-5',
  'xl:col-span-4',
  'xl:col-span-3',
  'xl:col-span-3',
  'xl:col-span-5',
  'xl:col-span-4',
];
const COMPACT_SPANS = new Set([2, 3]);

function externalSpanClass(count: number, index: number): string {
  if (count === 1) return 'md:col-span-2 xl:col-span-12';
  if (count === 2) return 'xl:col-span-6';
  return EXTERNAL_SPANS[index % EXTERNAL_SPANS.length];
}

function ServerListEmpty({
  query,
  onClearSearch,
  onCreate,
}: {
  query: string;
  onClearSearch: () => void;
  onCreate: () => void;
}) {
  const searching = Boolean(query.trim());
  const empty = (
    <EmptyState
      title={searching ? '没有匹配的 MCP' : '还没有外部 MCP'}
      description={
        searching
          ? '换一个名称或 slug 试试，内置 subdeck 卡片不受搜索影响。'
          : '新建 stdio 或 HTTP MCP 后即可检查工具、创建 Token 与导出配置。'
      }
      primary={
        searching ? (
          <Button variant="secondary" onClick={onClearSearch}>
            清除搜索
          </Button>
        ) : (
          <Button variant="secondary" onClick={onCreate}>
            新建外部 MCP
          </Button>
        )
      }
    />
  );
  if (searching) return empty;
  return (
    <div className="relative overflow-hidden rounded-lg">
      <WarmParticles />
      <div className="relative z-10 py-6">{empty}</div>
    </div>
  );
}

function ServerSkeletons() {
  return (
    <div className="flex flex-col gap-3">
      <div
        aria-hidden
        className="sd-skeleton h-[214px] rounded-lg border border-border-soft bg-surface"
      />
      <LoadingState variant="card" rows={3} />
    </div>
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
  const expanded = useIsExpanded();
  const usesSpans = props.visible.length >= 3;
  return (
    <div className="sd-list-enter grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-12 xl:items-start">
      {props.builtin ? (
        <div className="md:col-span-2 xl:col-span-12">
          <BuiltinServerCard
            server={props.builtin}
            actions={props.actions}
            updating={props.updating(props.builtin)}
          />
        </div>
      ) : null}
      {props.visible.map((server, index) => (
        <McpServerCard
          key={server.id}
          server={server}
          actions={props.actions}
          checking={props.checking(server)}
          updating={props.updating(server)}
          compact={expanded && usesSpans && COMPACT_SPANS.has(index % EXTERNAL_SPANS.length)}
          className={externalSpanClass(props.visible.length, index)}
          style={{ '--sd-i': index } as CSSProperties}
        />
      ))}
      {props.visible.length ? null : (
        <div className="md:col-span-2 xl:col-span-12">
          <ServerListEmpty
            query={props.query}
            onClearSearch={props.onClearSearch}
            onCreate={props.onCreate}
          />
        </div>
      )}
    </div>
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
    warningText(props.data?.warning) ||
    (props.data?.publicUrlAvailable === false ? '对外地址未配置，公开链接使用相对路径' : '');
  return (
    <>
      {warning ? (
        <p className="mb-3 rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-body text-warn">
          {warning}
        </p>
      ) : null}
      {props.pending ? (
        <ServerSkeletons />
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
