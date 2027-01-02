import { Button } from '@/components/ui/button';
import { DialogBody } from '@/components/ui/dialog';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { ListPagination } from '@/components/common/list-pagination';
import { LoadingState } from '@/components/common/loading-state';
import { OneTimeSecret } from '@/components/common/one-time-secret';
import { SearchInput } from '@/components/common/search-input';
import type { McpProfile, McpToken, McpTokenListResponse } from './types';
import type { OneTimeToken } from './token-dialog-state';
import { TokenSummary } from './token-summary';
import { TokenTable } from './token-table';

export interface TokenDialogBodyProps {
  loading: boolean;
  error: unknown;
  data: McpTokenListResponse | undefined;
  builtin: boolean;
  query: string;
  outOfRange: boolean;
  oneTime: OneTimeToken | null;
  actionError: string | null;
  onQueryChange: (value: string) => void;
  onClearSearch: () => void;
  onPageChange: (page: number) => void;
  onRetry: () => void;
  onDismissOneTime: () => void;
  onRotate: (token: McpToken) => void;
  onRevoke: (token: McpToken) => void;
  onPreview: (token: McpToken) => void;
}

interface TokenBodyListProps {
  tokens: McpToken[];
  profiles: McpProfile[];
  builtin: boolean;
  loading: boolean;
  searching: boolean;
  onClearSearch: () => void;
  onRetry: () => void;
  onRotate: (token: McpToken) => void;
  onRevoke: (token: McpToken) => void;
  onPreview: (token: McpToken) => void;
}

interface TokenBodyPaginationProps {
  pagination: NonNullable<McpTokenListResponse['pagination']>;
  onPageChange: (page: number) => void;
}

function renderOneTimeToken({
  oneTime,
  onDismissOneTime,
}: {
  oneTime: OneTimeToken | null;
  onDismissOneTime: () => void;
}) {
  if (!oneTime) return null;
  return (
    <OneTimeSecret
      title={`${oneTime.name} 的新 Token`}
      items={[{ label: `${oneTime.name} 的新 Token`, value: oneTime.value }]}
      description="旧值已立即失效；关闭此面板后无法再次查看。"
      onClose={onDismissOneTime}
    />
  );
}

function renderTokenActionError(actionError: string | null) {
  if (!actionError) return null;
  return (
    <p
      role="alert"
      className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger"
    >
      {actionError}
    </p>
  );
}

function TokenFilteredEmpty({ onClearSearch }: { onClearSearch: () => void }) {
  return (
    <EmptyState
      compact
      testId="token-filtered-empty"
      title="没有匹配的 Token。"
      description="换个 Token 名称或清空搜索。"
      primary={
        <Button variant="secondary" onClick={onClearSearch}>
          清除搜索
        </Button>
      }
    />
  );
}

function TokenExternalNotice() {
  return (
    <div className="rounded-sm border border-info/30 bg-info-soft px-2.5 py-2 text-meta text-info">
      <p>外部端点不使用 Profile：Token 可调用的工具由「工具范围」决定。</p>
      <p>范围为空表示「全部启用的工具」，并会自动包含之后新启用的工具。</p>
      <p>如需调整范围，请新建 Token 并撤销旧 Token。</p>
    </div>
  );
}

function TokenBodyList(props: TokenBodyListProps) {
  if (props.searching && props.tokens.length === 0) {
    return <TokenFilteredEmpty onClearSearch={props.onClearSearch} />;
  }
  return (
    <TokenTable
      tokens={props.tokens}
      profiles={props.profiles}
      builtin={props.builtin}
      loading={props.loading}
      onRetry={props.onRetry}
      onRotate={props.onRotate}
      onRevoke={props.onRevoke}
      onPreview={props.onPreview}
    />
  );
}

function TokenBodyPagination(props: TokenBodyPaginationProps) {
  const pagination = props.pagination;
  return (
    <ListPagination
      total={pagination.total}
      page={pagination.page}
      pageSize={pagination.pageSize}
      pageCount={pagination.totalPages}
      unit="个"
      testId="mcp-tokens-pagination"
      onPageChange={props.onPageChange}
    />
  );
}

export function TokenDialogBody(props: TokenDialogBodyProps) {
  const profiles: McpProfile[] = props.data?.meta.profiles ?? [];
  const tokens = props.data?.data ?? [];
  const pagination = props.data?.pagination;
  const searching = Boolean(props.query.trim());
  const showData = Boolean(props.data) && !props.outOfRange;
  const showPagination = Boolean(
    showData && pagination && pagination.total > 0 && !props.loading && !props.error,
  );
  return (
    <DialogBody className="flex flex-col gap-3">
      <SearchInput
        id="mcp-token-search"
        value={props.query}
        onChange={props.onQueryChange}
        onClear={props.onClearSearch}
        debounceMs={200}
        placeholder="搜索 Token 名称"
        label="搜索 Token"
        className="max-w-[320px]"
      />
      {props.loading || props.outOfRange ? <LoadingState variant="table" rows={4} /> : null}
      {props.error ? <ErrorState compact error={props.error} onRetry={props.onRetry} /> : null}
      {!props.builtin ? <TokenExternalNotice /> : null}
      {showData && props.data ? <TokenSummary summary={props.data.meta.summary} /> : null}
      {renderOneTimeToken({ oneTime: props.oneTime, onDismissOneTime: props.onDismissOneTime })}
      {renderTokenActionError(props.actionError)}
      {showData && props.data ? (
        <TokenBodyList
          tokens={tokens}
          profiles={profiles}
          builtin={props.builtin}
          loading={props.loading}
          searching={searching}
          onClearSearch={props.onClearSearch}
          onRetry={props.onRetry}
          onRotate={props.onRotate}
          onRevoke={props.onRevoke}
          onPreview={props.onPreview}
        />
      ) : null}
      {showPagination && pagination ? (
        <TokenBodyPagination pagination={pagination} onPageChange={props.onPageChange} />
      ) : null}
    </DialogBody>
  );
}
