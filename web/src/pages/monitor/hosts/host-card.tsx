import type { HostItem } from '../monitor-types';
import { HostCardHead, HostMetrics, HostSystemInfo, type HostCardActions } from './host-card-parts';
import { HostFooter, HostNetwork } from './host-card-network';
import { HostOptionalBlock } from './host-optional-block';
import { hostDataState, hostStatusLabel } from './hosts-model';
import './hosts.css';
import './hosts-version.css';

export type { HostCardActions };

export function HostCard({
  host,
  actions,
  latestVersion = '',
  copying = false,
  copied = false,
}: {
  host: HostItem;
  actions: HostCardActions;
  /** 服务端当前发布版本（GET /api/v1/hosts 顶层）；缺失/非法时不显示可升级。 */
  latestVersion?: string;
  copying?: boolean;
  copied?: boolean;
}) {
  return (
    <article
      data-testid={`host-card-${host.id}`}
      data-kind="host"
      data-status={host.status}
      data-data-state={hostDataState(host)}
      aria-label={`主机 ${host.name}，${hostStatusLabel(host.status)}`}
      className="host-card"
    >
      <HostCardHead host={host} />
      <HostSystemInfo host={host} latestVersion={latestVersion} />
      <HostMetrics host={host} />
      <HostNetwork host={host} />
      <HostOptionalBlock host={host} />
      <HostFooter host={host} actions={actions} copying={copying} copied={copied} />
    </article>
  );
}

function SkeletonBar({ className }: { className: string }) {
  return <span className={`host-skeleton-block ${className}`} aria-hidden />;
}

export function HostCardSkeleton() {
  return (
    <div className="host-card" data-testid="host-card-skeleton" aria-hidden>
      <div data-slot="head" className="host-slot-head flex items-center gap-2">
        <SkeletonBar className="size-8 shrink-0" />
        <SkeletonBar className="h-4 w-1/2" />
        <SkeletonBar className="ml-auto h-6 w-14" />
      </div>
      <div data-slot="system" className="host-slot-system flex flex-col gap-1">
        <SkeletonBar className="h-3 w-3/4" />
        <SkeletonBar className="h-2.5 w-1/2" />
      </div>
      <div data-slot="metrics" className="host-slot-metrics flex flex-col gap-2">
        <div className="grid grid-cols-2 gap-6">
          <SkeletonBar className="h-10" />
          <SkeletonBar className="h-10" />
        </div>
        <SkeletonBar className="h-6 w-full" />
        <SkeletonBar className="h-2 w-full" />
      </div>
      <div data-slot="network" className="host-slot-network flex flex-col gap-1.5">
        <SkeletonBar className="h-8" />
        <SkeletonBar className="h-3 w-2/3" />
      </div>
      <div data-slot="optional" className="host-slot-optional flex flex-col gap-1.5">
        <SkeletonBar className="h-3" />
        <SkeletonBar className="h-3" />
        <SkeletonBar className="h-3 w-3/4" />
      </div>
      <div data-slot="footer" className="host-slot-footer flex flex-col gap-1.5">
        <SkeletonBar className="h-3 w-2/3" />
        <SkeletonBar className="h-9" />
      </div>
    </div>
  );
}
