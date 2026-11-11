import { Monitor } from 'lucide-react';
import { Link } from 'react-router-dom';
import { formatNumber, formatRelative } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { StatusLamp } from '@/components/common/status-lamp';
import {
  clientFreshness,
  clientStatusInfo,
  type ClientRow,
  type ClientStatusData,
} from './services-model';

interface ClientTableProps {
  data: ClientStatusData;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  onRename: (row: ClientRow) => void;
}

export function ClientTable({ data, loading, error, onRetry, onRename }: ClientTableProps) {
  if (loading) {
    return (
      <div data-testid="state-loading">
        <LoadingState variant="table" rows={5} />
      </div>
    );
  }
  if (error) {
    return (
      <div data-testid="state-error">
        <ErrorState compact error={error} onRetry={onRetry} />
      </div>
    );
  }
  if (!data.entries.length) {
    return (
      <div data-testid="state-empty">
        <EmptyState
          icon={<Monitor aria-hidden className="size-6" />}
          title="还没有客户端访问记录"
          description="客户端访问资源或聚合后，这里会按类型汇总最近请求；只读聚合，不做设备追踪。"
          primary={
            <Button variant="secondary" size="sm" asChild>
              <Link to="/">查看资源</Link>
            </Button>
          }
        />
      </div>
    );
  }
  return (
    <div data-testid="client-ledger">
      <ClientLedgerTable rows={data.entries} onRename={onRename} />
      <ClientLedgerCards rows={data.entries} onRename={onRename} />
    </div>
  );
}

function ClientIdentity({ row }: { row: ClientRow }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="truncate text-body font-medium text-text">{row.displayName}</span>
      <span className="font-mono text-meta text-dim">{row.family}</span>
      {row.confirmed ? <Badge tone="success">已确认</Badge> : null}
    </div>
  );
}

function ClientStatusCell({ row }: { row: ClientRow }) {
  const status = clientStatusInfo(row);
  return (
    <div className="flex flex-col gap-0.5">
      <StatusLamp status={status.lamp} label={status.label} />
      <span className="font-mono text-meta text-dim">
        HTTP {row.lastStatus || '—'} · {clientFreshness(row)}
      </span>
    </div>
  );
}

function ClientTargets({ row }: { row: ClientRow }) {
  if (!row.targetTypes.length) return <span className="text-dim">—</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {row.targetTypes.map((target) => (
        <Badge key={target.type} tone="neutral">
          {target.label}
          <span className="text-muted">{formatNumber(target.count)}</span>
        </Badge>
      ))}
    </div>
  );
}

function RenameButton({ row, onRename }: { row: ClientRow; onRename: (row: ClientRow) => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      data-testid={`action-rename-client-${row.family}`}
      aria-label={`改客户端名称 ${row.displayName}`}
      onClick={() => onRename(row)}
    >
      改名
    </Button>
  );
}

function ClientLedgerTable({
  rows,
  onRename,
}: {
  rows: ClientRow[];
  onRename: (row: ClientRow) => void;
}) {
  return (
    <div className="hidden overflow-hidden rounded-sm border border-border-soft min-[900px]:block">
      <table className="w-full text-left text-meta">
        <thead className="bg-surface-sunken text-muted">
          <tr>
            <th className="px-3 py-2 font-medium">客户端</th>
            <th className="px-3 py-2 font-medium">最近访问</th>
            <th className="px-3 py-2 font-medium">请求数</th>
            <th className="px-3 py-2 font-medium">最近状态</th>
            <th className="px-3 py-2 font-medium">目标类型</th>
            <th className="px-3 py-2 font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.family} className="border-t border-border-soft align-top">
              <td className="px-3 py-2">
                <ClientIdentity row={row} />
              </td>
              <td className="px-3 py-2 text-text-soft">{formatRelative(row.latestAt)}</td>
              <td className="px-3 py-2 font-mono text-text-soft">
                {formatNumber(row.requestCount)}
              </td>
              <td className="px-3 py-2">
                <ClientStatusCell row={row} />
              </td>
              <td className="px-3 py-2">
                <ClientTargets row={row} />
              </td>
              <td className="px-3 py-2">
                <RenameButton row={row} onRename={onRename} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ClientLedgerCards({
  rows,
  onRename,
}: {
  rows: ClientRow[];
  onRename: (row: ClientRow) => void;
}) {
  return (
    <div className="flex flex-col gap-2 min-[900px]:hidden">
      {rows.map((row) => (
        <div
          key={row.family}
          data-testid={`client-card-${row.family}`}
          className="rounded-md border border-border-soft bg-surface p-3"
        >
          <div className="flex items-start justify-between gap-2">
            <ClientIdentity row={row} />
            <RenameButton row={row} onRename={onRename} />
          </div>
          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-meta">
            <div>
              <dt className="text-dim">最近访问</dt>
              <dd className="text-text-soft">{formatRelative(row.latestAt)}</dd>
            </div>
            <div>
              <dt className="text-dim">请求数</dt>
              <dd className="font-mono text-text-soft">{formatNumber(row.requestCount)}</dd>
            </div>
            <div>
              <dt className="text-dim">最近状态</dt>
              <dd>
                <ClientStatusCell row={row} />
              </dd>
            </div>
            <div>
              <dt className="text-dim">目标类型</dt>
              <dd className="mt-0.5">
                <ClientTargets row={row} />
              </dd>
            </div>
          </dl>
        </div>
      ))}
    </div>
  );
}
