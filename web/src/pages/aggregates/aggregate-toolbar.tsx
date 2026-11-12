import { ArrowUpRight, Plus, RefreshCw } from 'lucide-react';
import { ConsoleBand } from '@/components/common/console-band';
import { SearchInput } from '@/components/common/search-input';
import { StatReadout } from '@/components/common/stat-readout';
import { SceneHeader } from '@/components/effects/scene-header';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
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

function chipClass(active: boolean): string {
  return cn(
    'flex min-h-10 shrink-0 items-center gap-1.5 rounded-sm border px-2.5 text-label',
    active
      ? 'border-accent-border bg-accent-soft text-text'
      : 'border-transparent text-muted hover:bg-surface-hover hover:text-text',
  );
}

function KindChips({
  kind,
  counts,
  onChange,
}: {
  kind: AggregateFilter;
  counts: Record<string, number>;
  onChange: (kind: AggregateFilter) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="聚合类型"
      className="sd-scroll-x flex min-w-0 gap-1 overflow-x-auto border-b border-border-soft pb-2"
    >
      {FILTERS.map((filter) => {
        const active = filter.key === kind;
        if (filter.key === 'mcp') {
          // MCP 聚合是另一套实体：显示「独立页」徽标而不是计数占位，避免被误读为缺失数据。
          return (
            <button
              key={filter.key}
              type="button"
              role="tab"
              aria-selected={active}
              title="MCP 聚合在独立页面管理；点击查看独立页入口"
              aria-label="MCP 聚合，独立页管理；打开独立页入口"
              data-testid="filter-mcp"
              onClick={() => onChange(filter.key)}
              className={chipClass(active)}
            >
              {filter.label}
              <span
                aria-hidden
                className="inline-flex items-center gap-0.5 rounded-xs border border-border-soft px-1 py-px font-mono text-meta text-dim"
              >
                独立页
                <ArrowUpRight className="size-3" />
              </span>
            </button>
          );
        }
        return (
          <button
            key={filter.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(filter.key)}
            className={chipClass(active)}
          >
            {filter.label}
            <span className="font-mono text-meta text-dim num">{counts[filter.key] ?? 0}</span>
          </button>
        );
      })}
    </div>
  );
}

function Stats({
  totals,
}: {
  totals: { total: number; enabled: number; protected: number; cached: number };
}) {
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-2 md:grid-cols-4">
      <StatReadout label="聚合总数" value={totals.total} />
      <StatReadout label="已发布" value={totals.enabled} tone="success" />
      <StatReadout label="受保护" value={totals.protected} />
      <StatReadout label="有缓存" value={totals.cached} />
    </div>
  );
}

export interface AggregateToolbarProps {
  kind: AggregateFilter;
  counts: Record<string, number>;
  totals: { total: number; enabled: number; protected: number; cached: number };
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
  totals,
  search,
  refreshing,
  onKindChange,
  onSearchChange,
  onRefresh,
  onCreate,
}: AggregateToolbarProps) {
  return (
    <div className="flex flex-col">
      <SceneHeader
        variant="full"
        index="02"
        eyebrow="聚合配置"
        title="聚合配置"
        description="把资源组合成固定公开链接；密钥、缓存与发布状态集中管理。"
        pill={
          <>
            <span className="num">{totals.total} 条</span>
            <span aria-hidden>·</span>
            <span className="num">{totals.enabled} 已发布</span>
            <span aria-hidden>·</span>
            <span className="num">{totals.protected} 受保护</span>
          </>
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
        <Stats totals={totals} />
        <KindChips kind={kind} counts={counts} onChange={onKindChange} />
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            id="aggregate-search"
            value={search}
            onChange={onSearchChange}
            placeholder="搜索名称、slug、路径或订阅"
          />
          <span className="text-meta text-muted">筛选与搜索会写入 URL，可直接分享。</span>
        </div>
      </ConsoleBand>
    </div>
  );
}
