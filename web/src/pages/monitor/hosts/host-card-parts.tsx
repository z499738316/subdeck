import { useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Cpu, Gauge, HardDrive, MemoryStick, MoreHorizontal } from 'lucide-react';
import type { HostItem } from '@/lib/api-types';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { StatusChip } from '@/components/common/status-chip';
import { HostOsIcon } from './host-os-icon';
import { HostSegmentedBar } from './host-segmented-bar';
import {
  formatHostCapacityPair,
  formatHostLoad,
  formatHostPercent,
  hostDiskMount,
  hostDiskPercent,
  hostHasSample,
  hostIpLine,
  hostLoadTitle,
  hostMemoryPercent,
  hostStatusLabel,
  hostStatusTone,
  hostSystemLine,
} from './hosts-model';

export interface HostCardActions {
  onCopyInstall: (host: HostItem) => void;
  onAccess: (host: HostItem) => void;
  onEdit: (host: HostItem) => void;
  onRotate: (host: HostItem) => void;
  onDelete: (host: HostItem) => void;
}

export function HostMoreMenu({
  host,
  actions,
  testId,
}: {
  host: HostItem;
  actions: HostCardActions;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`主机操作：${host.name}`}
          data-testid={testId}
          className="size-8 shrink-0 max-md:size-10"
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => actions.onAccess(host)}>接入信息</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.onEdit(host)}>编辑</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.onRotate(host)}>轮换 token</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive onSelect={() => actions.onDelete(host)}>
          删除主机
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function HostCardHead({ host, actions }: { host: HostItem; actions: HostCardActions }) {
  return (
    <div data-slot="head" className="host-slot-head flex min-w-0 items-center gap-2">
      <HostOsIcon os={host.last?.os} />
      <h3
        className="host-name min-w-0 flex-1 truncate text-title-sm font-semibold"
        title={host.name}
      >
        {host.name}
      </h3>
      <StatusChip tone={hostStatusTone(host.status)} className="shrink-0">
        {hostStatusLabel(host.status)}
      </StatusChip>
      <HostMoreMenu host={host} actions={actions} />
    </div>
  );
}

export function HostSystemInfo({ host }: { host: HostItem }) {
  const system = hostSystemLine(host);
  const ipLine = hostIpLine(host);
  return (
    <div data-slot="system" className="host-slot-system flex min-w-0 flex-col gap-1.5">
      <span data-testid="host-os-line" className="host-os-line" title={system.line}>
        {system.prefix}
        <span data-testid="host-virt" title={`虚拟化 ${system.virt}`}>
          {system.virt}
        </span>
      </span>
      <span data-testid="host-ip-line" className="host-ip-line" title={ipLine}>
        {ipLine}
      </span>
    </div>
  );
}

function MetricCell({
  label,
  icon: Icon,
  value,
  valueTestId,
  detail,
  detailTestId,
  barTestId,
  barTone,
  barPercent,
}: {
  label: string;
  icon: LucideIcon;
  value: string;
  valueTestId: string;
  detail: string;
  detailTestId: string;
  barTestId: string;
  barTone: 'cpu' | 'mem' | 'disk';
  barPercent: number | null;
}) {
  return (
    <div className="host-metric-cell">
      <div className="host-metric-top">
        <span className="host-metric-label">
          <Icon aria-hidden className="size-[14px]" />
          {label}
        </span>
        <span className="host-metric-value" data-testid={valueTestId}>
          {value}
        </span>
      </div>
      <div className="host-metric-detail">
        <span className="host-detail-main" data-testid={detailTestId}>
          {detail}
        </span>
      </div>
      <HostSegmentedBar tone={barTone} percent={barPercent} testId={barTestId} />
    </div>
  );
}

function percentOf(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}

function cpuCoresText(host: HostItem): string {
  const cores = host.last?.cpuCores;
  if (!hostHasSample(host) || typeof cores !== 'number' || !Number.isFinite(cores) || cores <= 0) {
    return '—';
  }
  return `${Math.round(cores)} 核`;
}

function HostCpuMemMetrics({ host }: { host: HostItem }) {
  const hasSample = hostHasSample(host);
  const cpu = hasSample ? (host.last?.cpuPct ?? null) : null;
  const memPercent = hasSample ? hostMemoryPercent(host.last) : null;
  const memDetail = hasSample
    ? formatHostCapacityPair(host.last?.memUsedBytes, host.last?.memTotalBytes)
    : '—';
  return (
    <div className="host-metric-pair">
      <MetricCell
        label="CPU"
        icon={Cpu}
        value={formatHostPercent(cpu)}
        valueTestId="host-cpu"
        detail={cpuCoresText(host)}
        detailTestId="host-cpu-cores"
        barTestId="host-bar-cpu"
        barTone="cpu"
        barPercent={percentOf(cpu)}
      />
      <MetricCell
        label="内存"
        icon={MemoryStick}
        value={formatHostPercent(memPercent)}
        valueTestId="host-mem"
        detail={memDetail}
        detailTestId="host-mem-detail"
        barTestId="host-bar-mem"
        barTone="mem"
        barPercent={percentOf(memPercent)}
      />
    </div>
  );
}

function HostDiskLoadMetrics({ host }: { host: HostItem }) {
  const hasSample = hostHasSample(host);
  const diskPercent = hasSample ? hostDiskPercent(host.last) : null;
  const diskDetail = hasSample
    ? formatHostCapacityPair(host.last?.diskUsedBytes, host.last?.diskTotalBytes)
    : '—';
  return (
    <>
      <div className="host-metric-pair host-metric-pair--compact">
        <div className="host-metric-cell">
          <div className="host-metric-top">
            <span className="host-metric-label">
              <HardDrive aria-hidden className="size-[14px]" />
              磁盘
            </span>
            <span className="host-metric-value" data-testid="host-disk">
              {formatHostPercent(diskPercent)}
            </span>
          </div>
        </div>
        <div className="host-metric-cell">
          <div className="host-metric-top">
            <span className="host-metric-label">
              <Gauge aria-hidden className="size-[14px]" />
              负载
            </span>
            <span
              className="host-metric-value"
              data-testid="host-load"
              title={hostLoadTitle(host.last)}
            >
              {hasSample ? formatHostLoad(host.last?.load1) : '—'}
            </span>
          </div>
        </div>
      </div>
      <div className="host-metric-detail">
        <span className="host-detail-main" data-testid="host-disk-detail">
          {diskDetail}
        </span>
        <span className="host-detail-aux" data-testid="host-disk-fs">
          {hostDiskMount(host)}
        </span>
      </div>
      <HostSegmentedBar tone="disk" percent={percentOf(diskPercent)} testId="host-bar-disk" />
    </>
  );
}

export function HostMetrics({ host }: { host: HostItem }) {
  return (
    <div data-slot="metrics" className="host-slot-metrics host-metrics">
      <HostCpuMemMetrics host={host} />
      <HostDiskLoadMetrics host={host} />
    </div>
  );
}
