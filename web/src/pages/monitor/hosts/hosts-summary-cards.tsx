import type { HostsSummary } from '../monitor-types';
import { formatHostRate, hostRateParts } from './hosts-model';

export type HostsSummaryState = 'loading' | 'ready' | 'stale' | 'empty' | 'error';

function percentText(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value)}%` : '—';
}

function rateDownText(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? hostRateParts(value).value : '—';
}

function rateUpText(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const parts = hostRateParts(value);
  return parts.unit ? `${parts.value} ${parts.unit}` : parts.value;
}

function netTitle(summary: HostsSummary | null): string {
  return `下行 ${formatHostRate(summary?.netDown)}，上行 ${formatHostRate(summary?.netUp)}`;
}

function SummaryCardSkeleton({ testId }: { testId: string }) {
  return (
    <div data-testid={testId} className="hosts-summary-card">
      <span className="hosts-summary-skeleton" />
    </div>
  );
}

function SummarySkeleton() {
  return (
    <section
      data-testid="hosts-summary"
      data-state="loading"
      aria-label="主机汇总"
      aria-busy="true"
      role="status"
      className="hosts-summary-grid"
    >
      <SummaryCardSkeleton testId="hosts-summary-online" />
      <SummaryCardSkeleton testId="hosts-summary-resources" />
      <SummaryCardSkeleton testId="hosts-summary-net" />
      <SummaryCardSkeleton testId="hosts-summary-attention" />
    </section>
  );
}

function OnlineCard({
  online,
  total,
  error,
}: {
  online: number | '—';
  total: number;
  error: boolean;
}) {
  return (
    <div
      data-testid="hosts-summary-online"
      data-summary-card="online"
      className="hosts-summary-card"
    >
      <span className="hosts-summary-label text-success">在线</span>
      <span className="hosts-summary-value" data-testid="hosts-summary-online-value">
        {online}/{error ? '—' : total}
      </span>
    </div>
  );
}

function ResourcesCard({ values }: { values: HostsSummary | null }) {
  return (
    <div
      data-testid="hosts-summary-resources"
      data-summary-card="resources"
      className="hosts-summary-card"
    >
      <span className="hosts-summary-label">平均 CPU</span>
      <span className="hosts-summary-value" data-testid="hosts-summary-cpu">
        {values ? percentText(values.avgCpu) : '—'}
      </span>
      <span aria-hidden className="hosts-summary-sep">
        ·
      </span>
      <span className="hosts-summary-label">内存</span>
      <span className="hosts-summary-value" data-testid="hosts-summary-memory">
        {values ? percentText(values.avgMemory) : '—'}
      </span>
    </div>
  );
}

function NetCard({
  values,
  summary,
}: {
  values: HostsSummary | null;
  summary: HostsSummary | null;
}) {
  return (
    <div
      data-testid="hosts-summary-net"
      data-summary-card="net"
      title={netTitle(summary)}
      className="hosts-summary-card"
    >
      <span className="hosts-summary-label">下行</span>
      <span className="hosts-summary-value" data-testid="hosts-summary-net-down">
        {values ? rateDownText(values.netDown) : '—'}
      </span>
      <span aria-hidden className="hosts-summary-sep">
        ·
      </span>
      <span className="hosts-summary-label">上行</span>
      <span className="hosts-summary-value" data-testid="hosts-summary-net-up">
        {values ? rateUpText(values.netUp) : '—'}
      </span>
    </div>
  );
}

function AttentionCard({ offline, pending }: { offline: number | '—'; pending: number | '—' }) {
  return (
    <div
      data-testid="hosts-summary-attention"
      data-summary-card="attention"
      className="hosts-summary-card"
    >
      <span className="hosts-summary-label text-danger">离线</span>
      <span className="hosts-summary-value" data-testid="hosts-summary-offline">
        {offline}
      </span>
      <span aria-hidden className="hosts-summary-sep">
        ·
      </span>
      <span className="hosts-summary-label text-info">待接入</span>
      <span className="hosts-summary-value" data-testid="hosts-summary-pending">
        {pending}
      </span>
    </div>
  );
}

function SummaryValueCards({
  state,
  summary,
}: {
  state: HostsSummaryState;
  summary: HostsSummary | null;
}) {
  const error = state === 'error';
  const values = state === 'ready' || state === 'stale' ? summary : null;
  const total = values ? values.total : 0;
  const online = values ? values.online : error ? '—' : 0;
  const offline = values ? values.offline : error ? '—' : 0;
  const pending = values ? values.pending : error ? '—' : 0;
  return (
    <section
      data-testid="hosts-summary"
      data-state={state}
      aria-label="主机汇总"
      className="hosts-summary-grid"
    >
      <OnlineCard online={online} total={total} error={error} />
      <ResourcesCard values={values} />
      <NetCard values={values} summary={summary} />
      <AttentionCard offline={offline} pending={pending} />
    </section>
  );
}

/** 主机汇总 4 卡：固定 56、≥900 4 列、<900 2×2；不随筛选变化。 */
export function HostsSummaryCards({
  state,
  summary,
}: {
  state: HostsSummaryState;
  summary: HostsSummary | null;
}) {
  if (state === 'loading') return <SummarySkeleton />;
  return <SummaryValueCards state={state} summary={summary} />;
}
