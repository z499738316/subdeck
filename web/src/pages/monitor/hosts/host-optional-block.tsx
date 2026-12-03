import { Calendar } from 'lucide-react';
import type { HostItem } from '@/lib/api-types';
import { HostProbeBar } from './host-probe-bar';
import { HostTagChip } from './host-tag-chip';
import {
  formatHostLatency,
  formatHostLoss,
  hostExpiryInfo,
  hostHasSample,
  hostOptionalState,
  hostProbeCounts,
  hostProbeTitle,
  hostTagsForCard,
  hostTagsTitle,
} from './hosts-model';

const EXPIRY_TONE_CLASS = {
  soft: 'text-text-soft',
  warn: 'text-warn',
  danger: 'text-danger',
} as const;

function ProbeRow({ host }: { host: HostItem }) {
  const hasSample = hostHasSample(host);
  const latency = hasSample ? formatHostLatency(host.last?.latencyMs) : '—';
  const loss = hasSample ? formatHostLoss(host.last?.packetLossPct) : '—';
  const { received, lost } = hostProbeCounts(host);
  return (
    <div className="host-optional-row" title={hostProbeTitle(received, lost)}>
      <span className="host-optional-left">
        <span>
          延迟{' '}
          <span
            data-testid="host-latency"
            className="host-optional-value host-optional-value--collection"
          >
            {latency}
          </span>
          {' · '}丢包率{' '}
          <span
            data-testid="host-loss"
            className="host-optional-value host-optional-value--collection"
          >
            {loss}
          </span>
        </span>
      </span>
      <HostProbeBar received={received} lost={lost} />
    </div>
  );
}

function ExpiryRow({ host }: { host: HostItem }) {
  const expiry = hostExpiryInfo(host.expiresAt);
  return (
    <div className="host-optional-row" title={expiry.title}>
      <span className="host-optional-left">
        <Calendar aria-hidden className="size-[13px] shrink-0 text-dim" />
        <span>
          到期{' '}
          <span data-testid="host-expiry" className="host-optional-value">
            {expiry.dateText}
          </span>
        </span>
      </span>
      {expiry.hasValue ? (
        <span
          data-testid="host-expiry-status"
          className={`host-optional-status ${EXPIRY_TONE_CLASS[expiry.tone]}`}
        >
          {expiry.statusText}
        </span>
      ) : null}
    </div>
  );
}

function TagsRow({ host }: { host: HostItem }) {
  const tags = hostTagsForCard(host.tags);
  return (
    <div className="host-optional-row" aria-label="标签">
      <span className="host-optional-label">标签</span>
      {tags.length ? (
        <span data-testid="host-tags" title={hostTagsTitle(host.tags)} className="host-tag-list">
          {tags.map((tag, index) => (
            <HostTagChip key={tag} tag={tag} index={index} />
          ))}
        </span>
      ) : (
        <span data-testid="host-tags" className="host-tag-empty" title="标签 —">
          —
        </span>
      )}
    </div>
  );
}

/** 可选区 3 行：延迟/丢包 + 探测条、到期 + 状态、标签；所有状态固定占位。 */
export function HostOptionalBlock({ host }: { host: HostItem }) {
  return (
    <div
      data-slot="optional"
      data-testid="host-optional"
      data-state={hostOptionalState(host)}
      className="host-slot-optional host-optional"
    >
      <ProbeRow host={host} />
      <ExpiryRow host={host} />
      <TagsRow host={host} />
    </div>
  );
}
