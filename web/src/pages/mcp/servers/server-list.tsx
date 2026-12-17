import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { RefreshFailedBanner } from '@/components/common/refresh-failed-banner';
import { ListPagination } from '@/components/common/list-pagination';
import { ResourceCardGrid, ResourceCardSkeletons } from '@/components/common/resource-card-grid';
import { cardEntryStyle } from '@/components/common/card-entry';
import type { McpServer, McpServerListResponse } from '@/components/mcp/types';
import type { CheckOutcome } from '@/components/mcp/check-model';
import { warningText } from '@/lib/warning-text';
import { BuiltinServerCard, McpServerCard, type ServerCallbacks } from './server-cards';

function ServerListEmpty({ query, onClearSearch }: { query: string; onClearSearch: () => void }) {
  const searching = Boolean(query.trim());
  return (
    <EmptyState
      title={searching ? '没有匹配的 MCP' : '还没有外部 MCP。'}
      description={
        searching
          ? '换一个名称或标识试试，内置 subdeck 卡片不受搜索影响。'
          : '点击右上角 + 新建 MCP 服务。'
      }
      primary={
        searching ? (
          <Button variant="secondary" onClick={onClearSearch}>
            清除搜索
          </Button>
        ) : null
      }
    />
  );
}

/** 内置 + 外部 MCP 卡：与资源列表同一 1/2/3 列栅格与固定卡高。 */
function ServerGrid({
  builtin,
  visible,
  query,
  actions,
  checking,
  updating,
  feedback,
  onDismissFeedback,
  onClearSearch,
}: {
  builtin: McpServer | undefined;
  visible: McpServer[];
  query: string;
  actions: ServerCallbacks;
  checking: (server: McpServer) => boolean;
  updating: (server: McpServer) => boolean;
  feedback: Record<number, CheckOutcome>;
  onDismissFeedback: (serverId: number) => void;
  onClearSearch: () => void;
}) {
  const offset = builtin ? 1 : 0;
  return (
    <ResourceCardGrid testId="mcp-servers-grid">
      {builtin ? (
        <BuiltinServerCard
          server={builtin}
          actions={actions}
          updating={updating(builtin)}
          style={cardEntryStyle(0)}
        />
      ) : null}
      {visible.map((server, index) => (
        <McpServerCard
          key={server.id}
          server={server}
          actions={actions}
          checking={checking(server)}
          updating={updating(server)}
          feedback={feedback[server.id] ?? null}
          onDismissFeedback={() => onDismissFeedback(server.id)}
          style={cardEntryStyle(index + offset)}
        />
      ))}
      {visible.length ? null : (
        <div className="md:col-span-2 xl:col-span-3">
          <ServerListEmpty query={query} onClearSearch={onClearSearch} />
        </div>
      )}
    </ResourceCardGrid>
  );
}

function ServerListWarning({ data }: { data: McpServerListResponse | undefined }) {
  const warning =
    warningText(data?.meta.warning) ||
    (data?.meta.publicUrlAvailable === false ? '对外地址未配置，公开链接使用相对路径' : '');
  if (!warning) return null;
  return (
    <p className="mb-3 rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-body text-warn">
      {warning}
    </p>
  );
}

export interface ServerListSectionProps {
  query: string;
  onQueryChange: (value: string) => void;
  data: McpServerListResponse | undefined;
  pending: boolean;
  error: unknown;
  refreshFailed?: boolean;
  builtin: McpServer | undefined;
  visible: McpServer[];
  actions: ServerCallbacks;
  checking: (server: McpServer) => boolean;
  updating: (server: McpServer) => boolean;
  feedback: Record<number, CheckOutcome>;
  onDismissFeedback: (serverId: number) => void;
  onRetry: () => void;
  pagination?: {
    total: number;
    page: number;
    pageSize: number;
    pageCount: number;
  } | null;
  onPageChange?: (page: number) => void;
}

export function ServerListSection(props: ServerListSectionProps) {
  const showPagination = Boolean(
    props.pagination &&
    props.pagination.total > 0 &&
    props.onPageChange &&
    !props.pending &&
    !props.error,
  );
  return (
    <>
      <ServerListWarning data={props.data} />
      {props.refreshFailed ? (
        <RefreshFailedBanner
          message="MCP 服务刷新失败，数据可能不是最新"
          onRetry={props.onRetry}
          testId="mcp-servers-refresh-error"
        />
      ) : null}
      {props.pending ? (
        <ResourceCardSkeletons label="正在加载 MCP 服务" testId="mcp-servers-loading" count={2} />
      ) : props.error ? (
        <ErrorState error={props.error} onRetry={props.onRetry} />
      ) : (
        <>
          <ServerGrid
            builtin={props.builtin}
            visible={props.visible}
            query={props.query}
            actions={props.actions}
            checking={props.checking}
            updating={props.updating}
            feedback={props.feedback}
            onDismissFeedback={props.onDismissFeedback}
            onClearSearch={() => props.onQueryChange('')}
          />
          {showPagination && props.pagination && props.onPageChange ? (
            <ListPagination
              className="mt-6"
              total={props.pagination.total}
              page={props.pagination.page}
              pageSize={props.pagination.pageSize}
              pageCount={props.pagination.pageCount}
              unit="个"
              testId="mcp-servers-pagination"
              onPageChange={props.onPageChange}
            />
          ) : null}
        </>
      )}
    </>
  );
}
