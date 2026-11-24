import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { formatNumber, formatRelative } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Toolbar, ToolbarSpacer } from '@/components/common/toolbar';
import { ClientRenameDialog } from './client-rename-dialog';
import { ClientTable } from './client-table';
import {
  normalizeClientLabels,
  normalizeClientStatus,
  type ClientRow,
  type ClientStatusData,
} from './services-model';

const DAY_OPTIONS = [
  { value: '7', label: '近 7 天' },
  { value: '30', label: '近 30 天' },
] as const;

function ClientsToolbar({
  days,
  onDaysChange,
  fetching,
  onRefresh,
}: {
  days: '7' | '30';
  onDaysChange: (days: '7' | '30') => void;
  fetching: boolean;
  onRefresh: () => void;
}) {
  return (
    <Toolbar className="max-[390px]:flex-col max-[390px]:items-stretch">
      <div className="flex items-center gap-1" role="group" aria-label="统计范围">
        {DAY_OPTIONS.map((option) => (
          <Button
            key={option.value}
            size="sm"
            variant={days === option.value ? 'primary' : 'secondary'}
            aria-pressed={days === option.value}
            onClick={() => onDaysChange(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </div>
      <Button variant="secondary" size="sm" loading={fetching} onClick={onRefresh}>
        <RefreshCw aria-hidden className="size-3.5" />
        刷新
      </Button>
      <ToolbarSpacer />
    </Toolbar>
  );
}

export function ClientsSection() {
  const queryClient = useQueryClient();
  const [days, setDays] = React.useState<'7' | '30'>('7');
  const [renameTarget, setRenameTarget] = React.useState<ClientRow | null>(null);
  const daysNumber = Number(days);
  const statusQuery = useQuery({
    queryKey: queryKeys.clientStatus(daysNumber),
    queryFn: () => api.clientStatus(daysNumber),
  });
  const labelsQuery = useQuery({
    queryKey: queryKeys.clientLabels,
    queryFn: () => api.clientLabels(),
  });
  const data = React.useMemo(() => normalizeClientStatus(statusQuery.data), [statusQuery.data]);
  const labels = React.useMemo(() => normalizeClientLabels(labelsQuery.data), [labelsQuery.data]);
  const targetLabel = renameTarget
    ? (labels.find((item) => item.family === renameTarget.family) ?? null)
    : null;
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['clients', 'status'] }),
      queryClient.invalidateQueries({ queryKey: queryKeys.clientLabels }),
    ]);
  return (
    <div className="flex flex-col gap-3" data-testid="clients-section">
      <ClientsToolbar
        days={days}
        onDaysChange={setDays}
        fetching={statusQuery.isFetching}
        onRefresh={() => void statusQuery.refetch()}
      />
      <ClientSummary days={daysNumber} data={data} />
      <ClientTable
        data={data}
        loading={statusQuery.isPending}
        error={statusQuery.isError ? statusQuery.error : null}
        onRetry={() => void statusQuery.refetch()}
        onRename={setRenameTarget}
      />
      <p className="text-meta text-dim">
        只读聚合访问日志，不追踪设备、不保存 IP 与完整 User-Agent；目标类型最多展示 5 个。
      </p>
      <ClientRenameDialog
        open={Boolean(renameTarget)}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
        target={renameTarget}
        label={targetLabel}
        labels={labels}
        onSaved={() => void refresh()}
      />
    </div>
  );
}

function ClientSummary({ days, data }: { days: number; data: ClientStatusData }) {
  const statusRecords = data.entries.filter((row) => row.lastStatus > 0).length;
  return (
    <div
      data-testid="client-summary"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2 text-meta text-muted"
    >
      <span>
        近 {days} 天请求{' '}
        <strong className="font-mono text-text">{formatNumber(data.totalRequests)}</strong>
      </span>
      <span>
        客户端 <strong className="font-mono text-text">{data.entries.length}</strong>
      </span>
      <span>
        状态记录 <strong className="font-mono text-text">{statusRecords}</strong>
      </span>
      <span>更新于 {formatRelative(data.updatedAt)}</span>
    </div>
  );
}
