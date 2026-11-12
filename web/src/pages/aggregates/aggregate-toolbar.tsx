import { Plus, RefreshCw } from 'lucide-react';
import { ConsoleBand } from '@/components/common/console-band';
import { FilterChip } from '@/components/common/filter-bar';
import { SearchInput } from '@/components/common/search-input';
import { StatReadout } from '@/components/common/stat-readout';
import { SceneHeader } from '@/components/effects/scene-header';
import { Button } from '@/components/ui/button';
import { KIND_LABELS, type AggregateFilter } from './aggregate-model';

const FILTERS: { key: AggregateFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'substore', label: KIND_LABELS.substore },
  { key: 'rules', label: KIND_LABELS.rules },
  { key: 'tvbox', label: KIND_LABELS.tvbox },
  { key: 'book_source', label: KIND_LABELS.book_source },
  { key: 'ai', label: KIND_LABELS.ai },
  { key: 'profile', label: KIND_LABELS.profile },
  { key: 'mcp', label: 'MCP 聚合' },
];

export type SourceState = 'ready' | 'loading' | 'error';

export interface AggregateStats {
  total: number;
  enabled: number;
  protected: number;
  cached: number;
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
      className="sd-scroll-x flex min-w-0 gap-1 overflow-x-auto border-b border-border-soft pb-2"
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

function Stats({
  stats,
  normalState,
  mcpState,
}: {
  stats: AggregateStats;
  normalState: SourceState;
  mcpState: SourceState;
}) {
  const unavailable = normalState !== 'ready' && mcpState !== 'ready';
  const loading = unavailable && (normalState === 'loading' || mcpState === 'loading');
  const value = (count: number) => (loading ? '加载中' : unavailable ? '不可用' : count);
  // 有缓存只统计普通聚合：普通源未就绪时必须显示加载/不可用，不能显示假 0。
  const cached =
    normalState === 'ready' ? stats.cached : normalState === 'loading' ? '加载中' : '不可用';
  const notice = statsNotice(normalState, mcpState);
  return (
    <div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 md:grid-cols-4">
        <StatReadout label="聚合总数" value={value(stats.total)} />
        <StatReadout label="已发布" value={value(stats.enabled)} tone="success" />
        <StatReadout label="受保护" value={value(stats.protected)} />
        <StatReadout label="有缓存" value={cached} />
      </div>
      <p className="mt-2 text-meta text-muted">
        受保护：普通聚合按已保存密钥、MCP 按有效 Token；有缓存只统计普通聚合。
      </p>
      {notice ? (
        <p role="status" aria-live="polite" className="mt-1 text-meta text-warn">
          {notice}
        </p>
      ) : null}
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
  onKindChange,
  onSearchChange,
  onRefresh,
  onCreate,
}: AggregateToolbarProps) {
  // 胶囊只在两个数据源都就绪时显示，避免加载中/失败时出现假 0。
  const pillReady = normalState === 'ready' && mcpState === 'ready';
  return (
    <div className="flex flex-col">
      <SceneHeader
        variant="full"
        index="02"
        eyebrow="聚合配置"
        title="聚合配置"
        description="把资源组合成固定公开链接；密钥、缓存、发布状态与 MCP 聚合集中管理。"
        pill={
          pillReady ? (
            <>
              <span className="num">{stats.total} 条</span>
              <span aria-hidden>·</span>
              <span className="num">{stats.enabled} 已发布</span>
              <span aria-hidden>·</span>
              <span className="num">{stats.protected} 受保护</span>
            </>
          ) : undefined
        }
        actions={
          <>
            <Button variant="secondary" loading={refreshing} onClick={onRefresh}>
              <RefreshCw aria-hidden className="size-4" />
              刷新
            </Button>
            <Button variant="primary" onClick={onCreate}>
              <Plus aria-hidden className="size-4" />
              新建聚合
            </Button>
          </>
        }
      />
      <ConsoleBand aria-label="聚合筛选与统计" className="flex flex-col gap-3">
        <Stats stats={stats} normalState={normalState} mcpState={mcpState} />
        <KindChips kind={kind} counts={counts} mcpState={mcpState} onChange={onKindChange} />
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            id="aggregate-search"
            value={search}
            onChange={onSearchChange}
            placeholder="搜索名称、slug、说明或订阅"
          />
          <span className="text-meta text-muted" aria-live="polite">
            {resultCount === 'loading' ? '加载中…' : `${resultCount} 个结果`}
          </span>
          <span className="text-meta text-muted">筛选与搜索会写入 URL，可直接分享。</span>
        </div>
      </ConsoleBand>
    </div>
  );
}
