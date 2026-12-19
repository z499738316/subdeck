import { Copy, Download, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FilterChip } from '@/components/common/filter-bar';

const LEVELS = ['', 'debug', 'info', 'warn', 'error'] as const;
const LEVEL_LABELS: Record<string, string> = {
  '': '全部',
  debug: 'debug',
  info: 'info',
  warn: 'warn',
  error: 'error',
};

interface LogsToolbarProps {
  level: string;
  onLevel: (next: string) => void;
  onRefresh: () => void;
  onCopy: () => void;
  onDownload: () => void;
  canCopy: boolean;
  loading: boolean;
  downloading: boolean;
}

function LogsLevelFilter({ level, onLevel }: { level: string; onLevel: (next: string) => void }) {
  return (
    <div role="group" aria-label="按级别筛选" className="flex flex-wrap gap-1.5">
      {LEVELS.map((item) => (
        <FilterChip
          key={item || 'all'}
          active={level === item}
          data-testid={undefined}
          testId={`plugin-log-level-${item || 'all'}`}
          onClick={() => onLevel(item)}
        >
          {LEVEL_LABELS[item]}
        </FilterChip>
      ))}
    </div>
  );
}

function LogsToolbarActions({
  loading,
  downloading,
  canCopy,
  onRefresh,
  onCopy,
  onDownload,
}: {
  loading: boolean;
  downloading: boolean;
  canCopy: boolean;
  onRefresh: () => void;
  onCopy: () => void;
  onDownload: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="ghost"
        size="icon"
        aria-label="刷新日志"
        loading={loading}
        onClick={onRefresh}
      >
        <RefreshCw aria-hidden className="size-4" />
      </Button>
      <Button
        variant="secondary"
        size="sm"
        data-testid="plugin-log-copy"
        disabled={!canCopy}
        onClick={onCopy}
      >
        <Copy aria-hidden className="size-3.5" />
        复制日志
      </Button>
      <Button
        variant="secondary"
        size="sm"
        data-testid="plugin-log-download"
        loading={downloading}
        loadingLabel="下载中"
        disabled={!canCopy}
        onClick={onDownload}
      >
        <Download aria-hidden className="size-3.5" />
        下载日志
      </Button>
    </div>
  );
}

function LogsToolbar({
  level,
  onLevel,
  onRefresh,
  onCopy,
  onDownload,
  canCopy,
  loading,
  downloading,
}: LogsToolbarProps) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <LogsLevelFilter level={level} onLevel={onLevel} />
        <LogsToolbarActions
          loading={loading}
          downloading={downloading}
          canCopy={canCopy}
          onRefresh={onRefresh}
          onCopy={onCopy}
          onDownload={onDownload}
        />
      </div>
      <p className="text-hint text-dim">
        日志在保存前脱敏：已配置密码与 Authorization、Cookie、token
        等敏感内容会替换为固定掩码；单条最长 8 KiB。
      </p>
    </div>
  );
}

export { LogsToolbar };
