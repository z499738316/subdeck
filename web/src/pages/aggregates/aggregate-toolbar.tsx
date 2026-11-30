import type { ReactNode } from 'react';
import { CalendarClock, CheckCircle2, KeyRound, Layers, RefreshCw } from 'lucide-react';
import { FilterChip } from '@/components/common/filter-bar';
import { PageHero } from '@/components/common/page-hero';
import { SearchInput } from '@/components/common/search-input';
import { PageToolbar, StatStrip } from '@/components/common/page-toolbar';
import { Button } from '@/components/ui/button';
import { ResourceCreateAction } from '@/pages/resources/list/resource-create-action';
import { aggregateTypeName, KIND_LABELS, type AggregateFilter } from './aggregate-model';

const FILTERS: { key: AggregateFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'rules', label: KIND_LABELS.rules },
  { key: 'tvbox', label: KIND_LABELS.tvbox },
  { key: 'book_source', label: KIND_LABELS.book_source },
  { key: 'ai', label: KIND_LABELS.ai },
  { key: 'profile', label: KIND_LABELS.profile },
  { key: 'file', label: KIND_LABELS.file },
  { key: 'substore', label: KIND_LABELS.substore },
  { key: 'mcp', label: 'MCP 聚合' },
];

export type SourceState = 'ready' | 'loading' | 'error';

export interface AggregateStats {
  total: number;
  enabled: number;
  protected: number;
  /** 普通聚合 + MCP 中 expiresAt 非空且已过的数量（不等后台改写开关）。 */
  expired: number;
}

function KindChips({
  kind,
  counts,
  mcpState,
  onChange,
}: {
  kind: AggregateFilter;
  counts: Record<string, number>;
  mcpState: SourceState;
  onChange: (kind: AggregateFilter) => void;
}) {
  return (
    <div
      role="group"
      aria-label="聚合类型筛选"
      className="sd-page-tabs mb-4 mt-0 flex min-w-0 gap-1 overflow-x-auto pb-2"
    >
      {FILTERS.map((filter) => {
        const isMcp = filter.key === 'mcp';
        const count = isMcp ? (mcpState === 'ready' ? counts.mcp : undefined) : counts[filter.key];
        return (
          <FilterChip
            key={filter.key}
            active={filter.key === kind}
            count={count}
            title={
              isMcp && mcpState !== 'ready'
                ? `MCP 聚合${mcpState === 'loading' ? '加载中' : '不可用'}`
                : undefined
            }
            testId={`filter-${filter.key}`}
            onClick={() => onChange(filter.key)}
          >
            {filter.label}
          </FilterChip>
        );
      })}
    </div>
  );
}

function statsNotice(normalState: SourceState, mcpState: SourceState): string {
  if (normalState === 'error' && mcpState === 'error') return '统计不可用';
  if (normalState !== 'ready' && mcpState === 'ready') {
    return `普通聚合${normalState === 'loading' ? '加载中' : '不可用'}，统计仅含 MCP`;
  }
  if (mcpState !== 'ready' && normalState === 'ready') {
    return `MCP ${mcpState === 'loading' ? '加载中' : '不可用'}，统计与计数未含 MCP`;
  }
  if (normalState === 'loading' || mcpState === 'loading') return '统计加载中';
  return '';
}

function statsItems(stats: AggregateStats, normalState: SourceState, mcpState: SourceState) {
  const unavailable = normalState !== 'ready' && mcpState !== 'ready';
  const loading = unavailable && (normalState === 'loading' || mcpState === 'loading');
  const value = (count: number) => (loading ? '—' : unavailable ? '—' : count);
  const hint = loading ? '加载中' : unavailable ? '统计不可用' : undefined;
  // 已到期口径 = 普通聚合 + MCP：任一来源未就绪时显示 —，不显示假 0。
  const expiredReady = normalState === 'ready' && mcpState === 'ready';
  const expiredHint = expiredReady
    ? undefined
    : normalState === 'loading' || mcpState === 'loading'
      ? '加载中'
      : '统计不可用';
  return [
    { key: 'aggregate-total', label: '聚合总数', icon: Layers, value: value(stats.total), hint },
    {
      key: 'aggregate-enabled',
      label: '已发布',
      icon: CheckCircle2,
      tone: 'success' as const,
      value: value(stats.enabled),
      hint,
    },
    {
      key: 'aggregate-protected',
      label: '受保护',
      icon: KeyRound,
      value: value(stats.protected),
      hint,
    },
    {
      key: 'aggregate-expired',
      label: '已到期',
      icon: CalendarClock,
      tone: 'danger' as const,
      value: expiredReady ? stats.expired : '—',
      hint: expiredHint,
    },
  ];
}

function Stats({
  stats,
  normalState,
  mcpState,
}: {
  stats: AggregateStats;
  normalState: SourceState;
  mcpState: SourceState;
}) {
  const notice = statsNotice(normalState, mcpState);
  return (
    <div className="flex flex-col gap-2">
      <StatStrip items={statsItems(stats, normalState, mcpState)} />
      <p className="text-hint text-dim">受保护：普通聚合按已保存密钥、MCP 按有效 Token。</p>
      {notice ? (
        <p role="status" aria-live="polite" className="text-meta text-warn">
          {notice}
        </p>
      ) : null}
    </div>
  );
}

function createLabel(kind: AggregateFilter): string {
  if (kind === 'all') return '新建';
  if (kind === 'mcp') return '新建 MCP 聚合';
  if (kind === 'ai') return '新建 AI 聚合';
  return `新建${aggregateTypeName(kind)}`;
}

function SearchRow({
  kind,
  search,
  resultCount,
  refreshing,
  onSearchChange,
  onRefresh,
  onCreate,
}: Pick<
  AggregateToolbarProps,
  'kind' | 'search' | 'resultCount' | 'refreshing' | 'onSearchChange' | 'onRefresh' | 'onCreate'
>) {
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <SearchInput
        id="aggregate-search"
        value={search}
        onChange={onSearchChange}
        placeholder={kind === 'ai' ? '搜索名称、slug 或说明' : '搜索名称、slug、说明或订阅'}
        className="w-full flex-none md:w-[var(--layout-search-w)] md:min-w-0"
      />
      <span className="text-meta text-muted" aria-live="polite">
        {resultCount === 'loading' ? '加载中…' : `${resultCount} 个结果`}
      </span>
      <span className="text-hint text-dim max-md:hidden">筛选与搜索会写入 URL，可直接分享。</span>
      <div className="ml-auto flex flex-wrap items-center gap-2 max-md:w-full max-md:justify-end">
        <Button
          variant="ghost"
          size="icon-lg"
          loading={refreshing}
          aria-label="刷新"
          title="刷新"
          onClick={onRefresh}
          data-testid="action-refresh-aggregates"
        >
          {refreshing ? null : <RefreshCw aria-hidden className="size-4" />}
        </Button>
        <ResourceCreateAction
          onClick={onCreate}
          label={createLabel(kind)}
          testId="action-new-aggregate"
        />
      </div>
    </div>
  );
}

export interface AggregateToolbarProps {
  kind: AggregateFilter;
  counts: Record<string, number>;
  stats: AggregateStats;
  normalState: SourceState;
  mcpState: SourceState;
  resultCount: number | 'loading';
  search: string;
  refreshing: boolean;
  /** kind=ai 时替代通用统计条；其他 kind 不渲染。 */
  overview?: ReactNode;
  onKindChange: (kind: AggregateFilter) => void;
  onSearchChange: (value: string) => void;
  onRefresh: () => void;
  onCreate: () => void;
}

export function AggregateToolbar({
  kind,
  counts,
  stats,
  normalState,
  mcpState,
  resultCount,
  search,
  refreshing,
  overview,
  onKindChange,
  onSearchChange,
  onRefresh,
  onCreate,
}: AggregateToolbarProps) {
  const ai = kind === 'ai';
  return (
    <div className="flex flex-col">
      <PageHero title={ai ? 'AI 聚合' : '聚合'} />
      <div role="toolbar" aria-label="聚合筛选与统计" className="flex flex-col">
        <div className="mb-8">
          {ai ? overview : <Stats stats={stats} normalState={normalState} mcpState={mcpState} />}
        </div>
        <KindChips kind={kind} counts={counts} mcpState={mcpState} onChange={onKindChange} />
        <PageToolbar ariaLabel="聚合搜索" className="mb-6">
          <SearchRow
            kind={kind}
            search={search}
            resultCount={resultCount}
            refreshing={refreshing}
            onSearchChange={onSearchChange}
            onRefresh={onRefresh}
            onCreate={onCreate}
          />
        </PageToolbar>
      </div>
    </div>
  );
}
