import { useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Cpu,
  Gauge,
  HardDrive,
  MemoryStick,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { HostItem } from '../monitor-types';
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
  hostAgentVersionText,
  hostDiskMount,
  hostDiskPercent,
  hostHasSample,
  hostIpLine,
  hostLoadTitle,
  hostMemoryPercent,
  hostStatusLabel,
  hostStatusTone,
  hostSystemLine,
  hostUpgrade,
} from './hosts-model';

export interface HostCardActions {
  onCopyShort: (host: HostItem) => void;
  onCopyFull: (host: HostItem) => void;
  onAccess: (host: HostItem) => void;
  onHistory: (host: HostItem) => void;
  onEdit: (host: HostItem) => void;
  onRotate: (host: HostItem) => void;
  onDelete: (host: HostItem) => void;
}

/** 底部「更多」菜单：完整命令、编辑、轮换 token、删除；接入信息由图标按钮进入。 */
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
          aria-label={`更多操作：${host.name}`}
          title="更多操作"
          data-testid={testId}
          className="shrink-0"
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" sideOffset={6} collisionPadding={8}>
        <DropdownMenuItem
          data-testid="host-menu-copy-full"
          onSelect={() => actions.onCopyFull(host)}
        >
          <Terminal aria-hidden className="size-4" />
          复制完整命令
        </DropdownMenuItem>
        <DropdownMenuItem data-testid="host-menu-edit" onSelect={() => actions.onEdit(host)}>
          <Pencil aria-hidden className="size-4" />
          编辑
        </DropdownMenuItem>
        <DropdownMenuItem data-testid="host-menu-rotate" onSelect={() => actions.onRotate(host)}>
          <RefreshCw aria-hidden className="size-4" />
          轮换 token
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          destructive
          data-testid="host-menu-delete"
          onSelect={() => actions.onDelete(host)}
        >
          <Trash2 aria-hidden className="size-4" />
          删除主机
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function HostCardHead({ host }: { host: HostItem }) {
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
    </div>
  );
}

function HostAgentVersion({ host, latestVersion }: { host: HostItem; latestVersion: string }) {
  const current = hostAgentVersionText(host);
  const upgrade = hostUpgrade(host, latestVersion);
  if (!current) {
    return (
      <span
        data-testid="host-agent-version"
        data-state="unknown"
        title="采集器版本未上报"
        className="host-agent-version"
      >
        <span className="host-agent-label">agent</span> <span className="host-agent-ver">—</span>
        <span className="sr-only">（采集器版本未上报）</span>
      </span>
    );
  }
  const title = upgrade
    ? `采集器可升级：当前 ${upgrade.current}，最新 ${upgrade.latest}`
    : `采集器 ${current}`;
  return (
    <span
      data-testid="host-agent-version"
      data-version={current}
      data-latest-version={upgrade?.latest}
      data-state={upgrade ? 'upgrade' : 'current'}
      title={title}
      className="host-agent-version"
    >
      <span className="host-agent-label">agent</span>{' '}
      <span className="host-agent-ver">{current}</span>
      {upgrade ? (
        <>
          {' '}
          <span aria-hidden className="host-agent-sep">
            ·
          </span>{' '}
          <span
            data-testid="host-agent-upgrade"
            data-current-version={upgrade.current}
            data-latest-version={upgrade.latest}
            className="host-agent-upgrade"
          >
            <span className="host-agent-up">可升级</span>{' '}
            <span className="host-agent-latest">{upgrade.latest}</span>
          </span>
        </>
      ) : null}
    </span>
  );
}

export function HostSystemInfo({
  host,
  latestVersion = '',
}: {
  host: HostItem;
  latestVersion?: string;
}) {
  const system = hostSystemLine(host);
  const ipLine = hostIpLine(host);
  return (
    <div data-slot="system" className="host-slot-system flex min-w-0 flex-col gap-1">
      <span data-testid="host-os-line" className="host-os-line" title={system.line}>
        {system.prefix}
        <span data-testid="host-virt" title={`虚拟化 ${system.virt}`}>
          {system.virt}
        </span>
      </span>
      <div data-testid="host-system-meta" className="host-system-meta">
        <span data-testid="host-ip-line" className="host-ip-line" title={ipLine}>
          {ipLine}
        </span>
        <HostAgentVersion host={host} latestVersion={latestVersion} />
      </div>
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
