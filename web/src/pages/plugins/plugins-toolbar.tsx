import { CircleCheck, CircleStop, Download, Package, RefreshCw, SearchX } from 'lucide-react';
import type { PluginHostStats } from '@/lib/contracts/generated';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { FilterChip } from '@/components/common/filter-bar';
import { PageToolbar } from '@/components/common/page-toolbar';
import { SearchInput } from '@/components/common/search-input';
import { IconPod } from '@/components/common/icon-pod';

export interface PluginCounts {
  all: number;
  running: number;
  stopped: number;
  updatable: number;
  error: number;
}

function StatTile({
  testId,
  label,
  value,
  hint,
  tone,
  icon,
}: {
  testId: string;
  label: string;
  value: number;
  hint: string;
  tone: 'text' | 'success' | 'muted' | 'warn';
  icon: typeof Package;
}) {
  const valueClass = {
    text: 'text-text',
    success: 'text-success',
    muted: 'text-muted',
    warn: 'text-warn',
  }[tone];
  const iconTone = {
    text: 'var(--color-muted)',
    success: 'var(--color-success)',
    muted: 'var(--color-muted)',
    warn: 'var(--color-warn)',
  }[tone];
  return (
    <div className="sd-stat-tile flex min-w-0 items-start gap-3 p-4 md:p-6" data-testid={testId}>
      <IconPod kind="generic" size={40} icon={icon} tone={iconTone} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-label text-muted">{label}</div>
        <div
          className={`mt-1 truncate font-mono text-display font-semibold leading-[1.1] tabular-nums ${valueClass}`}
        >
          {value}
        </div>
        <div className="mt-1 truncate text-hint text-dim">{hint}</div>
      </div>
    </div>
  );
}

function StatsSkeleton() {
  return (
    <div
      role="status"
      aria-label="正在加载插件统计"
      className="grid grid-cols-2 gap-4 lg:grid-cols-4 lg:gap-6"
    >
      {[0, 1, 2, 3].map((item) => (
        <div key={item} className="sd-stat-tile sd-skeleton h-[104px] rounded-md" />
      ))}
    </div>
  );
}

export function PluginStats({ stats, loading }: { stats?: PluginHostStats; loading: boolean }) {
  if (loading || !stats) return <StatsSkeleton />;
  return (
    <div aria-label="插件统计" className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4 lg:gap-6">
      <StatTile
        testId="plugins-stat-installed"
        label="已安装"
        value={stats.installed}
        hint={`共 ${stats.installed} 个插件`}
        tone="text"
        icon={Package}
      />
      <StatTile
        testId="plugins-stat-running"
        label="运行中"
        value={stats.running}
        hint="健康检查通过"
        tone="success"
        icon={CircleCheck}
      />
      <StatTile
        testId="plugins-stat-stopped"
        label="已停止"
        value={stats.stopped}
        hint="保留配置与数据"
        tone="muted"
        icon={CircleStop}
      />
      <StatTile
        testId="plugins-stat-updatable"
        label="可升级"
        value={stats.updatable}
        hint="有新版本可用"
        tone="warn"
        icon={Download}
      />
    </div>
  );
}

const FILTERS: Array<{ key: string; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'running', label: '运行中' },
  { key: 'stopped', label: '已停止' },
  { key: 'updatable', label: '可升级' },
  { key: 'error', label: '异常' },
];

export interface PluginsToolbarProps {
  status: string;
  q: string;
  counts: PluginCounts;
  shown: number;
  refreshing: boolean;
  onStatus: (status: string) => void;
  onQuery: (q: string) => void;
  onRefresh: () => void;
}

export function PluginsToolbar({
  status,
  q,
  counts,
  shown,
  refreshing,
  onStatus,
  onQuery,
  onRefresh,
}: PluginsToolbarProps) {
  return (
    <PageToolbar ariaLabel="插件筛选与搜索">
      <div role="group" aria-label="按状态筛选" className="flex flex-wrap gap-2">
        {FILTERS.map((item) => (
          <FilterChip
            key={item.key}
            active={status === item.key}
            count={counts[item.key as keyof PluginCounts]}
            testId={`plugins-filter-${item.key}`}
            onClick={() => onStatus(item.key)}
          >
            {item.label}
          </FilterChip>
        ))}
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-2 md:ml-auto md:flex-none">
        <SearchInput
          id="plugins-search"
          value={q}
          onChange={onQuery}
          label="搜索插件名称或描述"
          placeholder="搜索插件名称、描述…"
          className="md:w-[320px]"
        />
        <Button
          variant="ghost"
          size="icon"
          aria-label="刷新插件列表"
          title="刷新"
          data-testid="plugins-refresh"
          disabled={refreshing}
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden className={`size-4 ${refreshing ? 'animate-spin' : ''}`} />
        </Button>
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        当前显示 {shown} 个插件
      </span>
    </PageToolbar>
  );
}

export function PluginsNoResults({ onClear }: { onClear: () => void }) {
  return (
    <EmptyState
      compact
      testId="plugins-no-results"
      icon={<SearchX className="size-5" />}
      title="没有符合条件的插件"
      description="调整筛选或搜索关键词后重试。"
      primary={
        <Button variant="secondary" size="sm" onClick={onClear}>
          清除筛选
        </Button>
      }
    />
  );
}
