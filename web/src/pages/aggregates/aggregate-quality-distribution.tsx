import { formatNumber } from '@/lib/format';
import { sortDistribution, type DistributionItem } from './aggregate-quality-model';

const PROTOCOL_TITLE_ID = 'aggregate-quality-protocol-title';
const REGION_TITLE_ID = 'aggregate-quality-region-title';

function DistributionList({
  title,
  titleId,
  items,
  mono,
}: {
  title: string;
  titleId: string;
  items: DistributionItem[];
  mono: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={titleId}>
      <h4 id={titleId} className="text-label font-medium text-text-soft">
        {title}
      </h4>
      <ul
        aria-label={title}
        className="mt-1 grid grid-cols-1 gap-x-6 gap-y-0 sm:grid-cols-2 lg:grid-cols-3"
      >
        {items.map((item) => (
          <li
            key={item.name}
            className="flex min-h-8 items-baseline justify-between gap-2 py-0.5 text-meta"
          >
            <span
              className={
                mono
                  ? 'min-w-0 truncate font-mono text-text-soft'
                  : 'min-w-0 truncate text-text-soft'
              }
              title={item.name}
            >
              {item.name}
            </span>
            <span className="shrink-0 font-mono tabular-nums text-text">
              {formatNumber(item.count)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 协议/地区分布：完整列出非零项，计数右对齐，合计与节点数对账。 */
export function AggregateQualityDistribution({
  protocols,
  regions,
  total,
  partial = false,
}: {
  protocols: unknown;
  regions: unknown;
  total: number;
  partial?: boolean;
}) {
  if (total <= 0) return null;
  const protocolItems = sortDistribution(protocols);
  const regionItems = sortDistribution(regions);
  if (protocolItems.length === 0 && regionItems.length === 0) return null;
  return (
    <div className="mt-4 flex flex-col gap-4">
      <DistributionList title="协议分布" titleId={PROTOCOL_TITLE_ID} items={protocolItems} mono />
      <DistributionList
        title="地区分布"
        titleId={REGION_TITLE_ID}
        items={regionItems}
        mono={false}
      />
      <p className="text-hint text-dim">
        合计 {formatNumber(total)}
        {partial ? ' · 部分结果' : ''}
      </p>
    </div>
  );
}
