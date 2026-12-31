/**
 * 「回答反馈」子视图（Phase 4 批 5，02-ui §3.1.3 / §4.3）：评分 / 角色筛选、弱提示、
 * 纯文本列表、游标加载更多追加；汇总计数来自同一响应的全局 summary（与角色列表共享
 * 默认页查询键，页面只发一次默认请求）。
 */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { InlineError } from '@/components/common/inline-error';
import { Button } from '@/components/ui/button';
import { aiWorkbenchApi, aiWorkbenchConfigApi } from '@/lib/api/ai-workbench';
import type {
  AiWorkbenchFeedbackListQuery,
  AiWorkbenchFeedbackListResponse,
  AiWorkbenchRoleItem,
} from '@/lib/contracts/generated';
import { FeedbackFilters, type FeedbackFilter, type RoleOption } from './feedback-filters';
import { FeedbackItems, FeedbackSkeleton, type FeedbackItem } from './feedback-items';

export type { FeedbackFilter } from './feedback-filters';

interface FeedbackViewState extends FeedbackFilter {
  cursor?: number;
}

type FeedbackSummary = AiWorkbenchFeedbackListResponse['summary'];

/** 查询键：默认筛选（三个键均为 undefined）与角色面板汇总查询同键。 */
export function feedbackQueryKey(filter: FeedbackViewState): readonly unknown[] {
  return [
    'ai-workbench',
    'feedback',
    { rating: filter.rating, agentId: filter.agentId, cursor: filter.cursor },
  ];
}

/** 读取一页反馈（limit 固定 20；省略未设置的筛选与游标）。 */
export function fetchFeedbackPage(
  filter: FeedbackViewState,
): Promise<AiWorkbenchFeedbackListResponse> {
  const query: AiWorkbenchFeedbackListQuery = { limit: 20 };
  if (filter.rating !== undefined) query.rating = filter.rating;
  if (filter.agentId !== undefined) query.agentId = filter.agentId;
  if (filter.cursor !== undefined) query.cursor = filter.cursor;
  return aiWorkbenchApi.feedbackList(query);
}

function useFeedbackPages(filter: FeedbackFilter) {
  const filterRating = filter.rating;
  const filterAgentId = filter.agentId;
  const [view, setView] = React.useState<FeedbackViewState>({
    rating: filterRating,
    agentId: filterAgentId,
  });
  const [pages, setPages] = React.useState<AiWorkbenchFeedbackListResponse[]>([]);
  const appendedRef = React.useRef('');
  const query = useQuery({
    queryKey: feedbackQueryKey(view),
    queryFn: () => fetchFeedbackPage(view),
    retry: false,
  });
  const summaryQuery = useQuery({
    queryKey: feedbackQueryKey({}),
    queryFn: () => fetchFeedbackPage({}),
    retry: false,
  });
  const rolesQuery = useQuery({
    queryKey: ['ai-workbench', 'roles'],
    queryFn: () => aiWorkbenchConfigApi.roles(),
    retry: false,
  });
  const aligned = view.rating === filterRating && view.agentId === filterAgentId;
  React.useEffect(() => {
    setView((previous) =>
      previous.rating === filterRating && previous.agentId === filterAgentId
        ? previous
        : { rating: filterRating, agentId: filterAgentId },
    );
  }, [filterRating, filterAgentId]);
  React.useEffect(() => {
    setPages([]);
    appendedRef.current = '';
  }, [filterRating, filterAgentId]);
  React.useEffect(() => {
    if (!aligned || query.data === undefined) return;
    const key = `${view.rating ?? ''}|${view.agentId ?? ''}|${view.cursor ?? ''}`;
    if (appendedRef.current === key) return;
    appendedRef.current = key;
    setPages((previous) => [...previous, query.data]);
  }, [aligned, query.data, view]);
  const nextCursor = pages.length > 0 ? pages[pages.length - 1].nextCursor : null;
  const loadMore = (): void => {
    if (!aligned || nextCursor === null) return;
    setView((previous) => ({ ...previous, cursor: nextCursor }));
  };
  return { view, pages, query, summaryQuery, rolesQuery, aligned, nextCursor, loadMore };
}

function roleOptionsOf(
  summary: FeedbackSummary | undefined,
  roles: AiWorkbenchRoleItem[] | undefined,
  rolesLoaded: boolean,
  selectedAgentId: number | undefined,
): RoleOption[] {
  const known = new Map((roles ?? []).map((item) => [item.id, item.name]));
  const entries: Array<{ agentId: number; agentName: string }> = [];
  for (const item of summary?.byRole ?? []) {
    if (item.agentId !== null) entries.push({ agentId: item.agentId, agentName: item.agentName });
  }
  if (selectedAgentId !== undefined && !entries.some((item) => item.agentId === selectedAgentId)) {
    entries.push({ agentId: selectedAgentId, agentName: known.get(selectedAgentId) ?? '' });
  }
  return entries.map((item, index) => {
    const name = item.agentName.trim() || known.get(item.agentId) || '未知角色';
    const deleted = rolesLoaded && !known.has(item.agentId);
    return {
      key: `${item.agentId}-${index}`,
      value: String(item.agentId),
      label: deleted ? `${name}（已删除角色）` : name,
    };
  });
}

function mergeFilterRating(
  filter: FeedbackFilter,
  rating: 'up' | 'down' | undefined,
): FeedbackFilter {
  const next: FeedbackFilter = {};
  if (rating !== undefined) next.rating = rating;
  if (filter.agentId !== undefined) next.agentId = filter.agentId;
  return next;
}

function mergeFilterAgent(filter: FeedbackFilter, agentId: number | undefined): FeedbackFilter {
  const next: FeedbackFilter = {};
  if (filter.rating !== undefined) next.rating = filter.rating;
  if (agentId !== undefined) next.agentId = agentId;
  return next;
}

function useFeedbackDerived(
  model: ReturnType<typeof useFeedbackPages>,
  filter: FeedbackFilter,
): {
  totals: { up: number; down: number };
  roleOptions: RoleOption[];
  items: FeedbackItem[];
  hasLoaded: boolean;
  firstError: boolean;
  loadMoreError: boolean;
  loadMoreLoading: boolean;
} {
  const summary =
    model.query.data?.summary ??
    model.summaryQuery.data?.summary ??
    model.pages[model.pages.length - 1]?.summary;
  const totals = summary?.totals ?? { up: 0, down: 0 };
  const roleOptions = roleOptionsOf(
    summary,
    model.rolesQuery.data?.data.roles,
    model.rolesQuery.isSuccess,
    filter.agentId,
  );
  const items = model.pages.flatMap((page) => page.data);
  const hasLoaded = model.pages.length > 0;
  return {
    totals,
    roleOptions,
    items,
    hasLoaded,
    firstError: model.aligned && !hasLoaded && model.query.isError,
    loadMoreError: model.aligned && hasLoaded && model.query.isError,
    loadMoreLoading:
      model.aligned && hasLoaded && model.query.isFetching && model.view.cursor !== undefined,
  };
}

function FeedbackEmptyView({
  hasFilter,
  onClear,
}: {
  hasFilter: boolean;
  onClear(): void;
}): React.ReactElement {
  if (!hasFilter) {
    return (
      <p className="mt-3 text-meta text-muted" data-testid="feedback-empty">
        还没有反馈
      </p>
    );
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="feedback-empty-filtered">
      <p className="text-meta text-muted">没有符合条件的反馈</p>
      <Button variant="secondary" size="sm" data-testid="feedback-clear-filters" onClick={onClear}>
        清除筛选
      </Button>
    </div>
  );
}

function FeedbackResults({
  aligned,
  hasLoaded,
  firstError,
  loadMoreError,
  loadMoreLoading,
  items,
  hasFilter,
  nextCursor,
  onLoadMore,
  onRetry,
  onClear,
}: {
  aligned: boolean;
  hasLoaded: boolean;
  firstError: boolean;
  loadMoreError: boolean;
  loadMoreLoading: boolean;
  items: FeedbackItem[];
  hasFilter: boolean;
  nextCursor: number | null;
  onLoadMore(): void;
  onRetry(): void;
  onClear(): void;
}): React.ReactElement {
  if (!aligned || (!hasLoaded && !firstError)) return <FeedbackSkeleton />;
  if (firstError) {
    return (
      <div className="mt-3">
        <InlineError message="反馈读取失败" onRetry={onRetry} testId="feedback-error" />
      </div>
    );
  }
  if (items.length === 0 && !loadMoreError) {
    return <FeedbackEmptyView hasFilter={hasFilter} onClear={onClear} />;
  }
  return (
    <FeedbackItems
      items={items}
      nextCursor={nextCursor}
      loadMoreLoading={loadMoreLoading}
      loadMoreError={loadMoreError}
      onLoadMore={onLoadMore}
      onRetry={onRetry}
    />
  );
}

export interface FeedbackViewProps {
  filter: FeedbackFilter;
  onFilterChange(next: FeedbackFilter): void;
}

export function FeedbackView({ filter, onFilterChange }: FeedbackViewProps): React.ReactElement {
  const model = useFeedbackPages(filter);
  const derived = useFeedbackDerived(model, filter);
  return (
    <div data-testid="feedback-view">
      <FeedbackFilters
        filter={filter}
        totals={derived.totals}
        roleOptions={derived.roleOptions}
        onRating={(rating) => onFilterChange(mergeFilterRating(filter, rating))}
        onAgent={(agentId) => onFilterChange(mergeFilterAgent(filter, agentId))}
      />
      <p className="mt-2 text-hint text-dim" data-testid="feedback-redacted-hint">
        摘录中的链接、地址与密钥样式替换为占位
      </p>
      <FeedbackResults
        aligned={model.aligned}
        hasLoaded={derived.hasLoaded}
        firstError={derived.firstError}
        loadMoreError={derived.loadMoreError}
        loadMoreLoading={derived.loadMoreLoading}
        items={derived.items}
        hasFilter={filter.rating !== undefined || filter.agentId !== undefined}
        nextCursor={model.nextCursor}
        onLoadMore={model.loadMore}
        onRetry={() => void model.query.refetch()}
        onClear={() => onFilterChange({})}
      />
    </div>
  );
}
