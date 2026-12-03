import { ArrowDown, ArrowUp, Check, Copy, Globe, Link2 } from 'lucide-react';
import type { HostItem } from '@/lib/api-types';
import { Button } from '@/components/ui/button';
import { HostNetChart } from './host-net-chart';
import { HostMoreMenu, type HostCardActions } from './host-card-parts';
import {
  formatHostCapacity,
  formatHostDateTime,
  formatHostUptime,
  hostHasSample,
  hostLastReportText,
  hostRateParts,
} from './hosts-model';

function HostNetLive({ host }: { host: HostItem }) {
  const hasSample = hostHasSample(host);
  const up = hasSample ? hostRateParts(host.rateUp) : { value: '—', unit: '' };
  const down = hasSample ? hostRateParts(host.rateDown) : { value: '—', unit: '' };
  return (
    <div className="host-net-live">
      <div className="host-net-item">
        <span className="host-net-label">
          <ArrowUp aria-hidden className="size-[13px]" />
          上行
        </span>
        <span className="host-net-number">
          <span data-testid="host-net-up" className="host-net-value">
            {up.value}
          </span>
          {up.unit ? <span className="host-net-unit">{up.unit}</span> : null}
        </span>
      </div>
      <div className="host-net-item">
        <span className="host-net-label">
          <ArrowDown aria-hidden className="size-[13px]" />
          下行
        </span>
        <span className="host-net-number">
          <span data-testid="host-net-down" className="host-net-value">
            {down.value}
          </span>
          {down.unit ? <span className="host-net-unit">{down.unit}</span> : null}
        </span>
      </div>
    </div>
  );
}

function HostNetTotals({ host }: { host: HostItem }) {
  const hasSample = hostHasSample(host);
  const out = hasSample ? formatHostCapacity(host.last?.netTxTotalBytes) : '—';
  const incoming = hasSample ? formatHostCapacity(host.last?.netRxTotalBytes) : '—';
  return (
    <div className="host-net-total">
      <span className="host-net-totals">
        <span title="本次启动以来">
          <Globe aria-hidden className="size-[13px]" />
          出站{' '}
          <span data-testid="host-net-out" className="host-num">
            {out}
          </span>
        </span>
        <span title="本次启动以来">
          <Globe aria-hidden className="size-[13px]" />
          入站{' '}
          <span data-testid="host-net-in" className="host-num">
            {incoming}
          </span>
        </span>
      </span>
      <span aria-hidden className="host-net-legend">
        <span className="host-net-legend-dot" style={{ background: 'var(--color-chart-3)' }} />
        下行
        <span className="host-net-legend-dot" style={{ background: 'var(--color-chart-5)' }} />
        上行
      </span>
    </div>
  );
}

export function HostNetwork({ host }: { host: HostItem }) {
  const hasSample = hostHasSample(host);
  return (
    <div data-slot="network" className="host-slot-network host-network">
      <HostNetLive host={host} />
      <HostNetChart
        down={host.series?.down ?? []}
        up={host.series?.up ?? []}
        status={host.status}
        rateDown={hasSample ? host.rateDown : null}
        rateUp={hasSample ? host.rateUp : null}
      />
      <HostNetTotals host={host} />
    </div>
  );
}

export function HostFooter({
  host,
  actions,
  copying,
  copied,
}: {
  host: HostItem;
  actions: HostCardActions;
  copying: boolean;
  copied: boolean;
}) {
  const hasSample = hostHasSample(host);
  const uptime = hasSample ? formatHostUptime(host.last?.uptimeSeconds) : '—';
  return (
    <div data-slot="footer" className="host-slot-footer host-footer">
      <div className="host-footer-meta">
        <span className="host-footer-left">
          运行 <span data-testid="host-uptime">{uptime}</span>
        </span>
        <span
          className="host-footer-right"
          data-testid="host-last-report"
          title={host.lastSeenAt ? formatHostDateTime(host.lastSeenAt) : '尚未上报'}
        >
          {hostLastReportText(host)}
        </span>
      </div>
      <div className="host-footer-actions">
        <Button
          variant={host.status === 'pending' ? 'primary' : 'secondary'}
          aria-label={`复制安装命令：${host.name}`}
          data-testid="host-copy-install"
          loading={copying}
          loadingLabel="复制安装命令"
          onClick={() => actions.onCopyInstall(host)}
          className="h-9 min-w-0 flex-1 justify-start gap-1.5 px-2 max-md:h-10"
        >
          {copied ? (
            <Check aria-hidden className="size-4 shrink-0" />
          ) : (
            <Copy aria-hidden className="size-4 shrink-0" />
          )}
          <span className="truncate">复制安装命令</span>
        </Button>
        <Button
          variant="ghost"
          aria-label={`接入信息：${host.name}`}
          data-testid="host-access"
          onClick={() => actions.onAccess(host)}
          className="h-9 shrink-0 gap-1.5 px-2 max-md:h-10"
        >
          <Link2 aria-hidden className="size-4" />
          <span>接入信息</span>
        </Button>
        <HostMoreMenu host={host} actions={actions} testId="host-menu" />
      </div>
    </div>
  );
}
