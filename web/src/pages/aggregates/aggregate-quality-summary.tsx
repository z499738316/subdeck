import { TrendingDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatDateTime, formatNumber, formatRelative } from '@/lib/format';
import {
  changeText,
  changeTitle,
  deltaItems,
  failureAtLabel,
  failureIsNewer,
  failureLabel,
  type QualityChange,
  type QualityFailure,
  type QualityFormatView,
  type QualityPoint,
} from './aggregate-quality-model';

function StatItem({ label, title, value }: { label: string; title: string; value: string }) {
  return (
    <div>
      <dt className="text-hint text-dim">{label}</dt>
      <dd className="mt-0.5 font-mono text-body font-semibold tabular-nums text-text" title={title}>
        {value}
      </dd>
    </div>
  );
}

function DeltaLines({ change }: { change: QualityChange }) {
  const rows = [
    { label: '协议', items: deltaItems(change.protocolDelta), mono: true },
    { label: '地区', items: deltaItems(change.regionDelta), mono: false },
  ].filter((row) => row.items.length > 0);
  if (rows.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-meta text-muted">
      {rows.map((row) => (
        <li key={row.label} className="break-words">
          {row.label}{' '}
          {row.items.map((item, index) => (
            <span key={item.name}>
              {index > 0 ? ' · ' : null}
              <span className={row.mono ? 'font-mono text-text-soft' : 'text-text-soft'}>
                {item.name}
              </span>{' '}
              <span className="font-mono tabular-nums text-text-soft">{item.text}</span>
            </span>
          ))}
        </li>
      ))}
    </ul>
  );
}

function DropNotice() {
  return (
    <div className="flex flex-col gap-0.5 text-hint">
      <p className="text-warn">达到骤降阈值。</p>
      <p className="text-text-soft">通知在聚合编辑器开启，渠道勾选「订阅节点骤降」。</p>
    </div>
  );
}

function ChangeBlock({ view, latest }: { view: QualityFormatView; latest: QualityPoint }) {
  if (view.seriesChanged) {
    return (
      <p className="text-meta text-text-soft">
        <span className="font-semibold text-warn">成员已变更</span>
        ，下一次成功生成后开始新序列。
      </p>
    );
  }
  const change = view.change;
  if (!change) return null;
  const text = changeText(change);
  if (!text) return null;
  const title = changeTitle(change, latest.nodeCount);
  const dropped = Boolean(view.dropped) && !latest.partial;
  const changed = change.kind === 'changed';
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-meta">
        <span
          className={cn('font-mono tabular-nums', changed ? 'text-text-soft' : 'text-muted')}
          title={title ?? undefined}
        >
          {text}
        </span>
        {dropped ? (
          <span className="inline-flex items-center gap-1 font-semibold text-warn">
            <TrendingDown aria-hidden className="size-3.5" />
            骤降
          </span>
        ) : null}
      </div>
      {changed ? <DeltaLines change={change} /> : null}
      {dropped ? <DropNotice /> : null}
    </div>
  );
}

function FailureNote({ failure }: { failure: QualityFailure }) {
  const at = failureAtLabel(failure.at);
  return (
    <p className="text-warn">
      最近统计失败：{failureLabel(failure.category)} ·{' '}
      <time dateTime={failure.at} title={at}>
        {at}
      </time>
    </p>
  );
}

function SummaryNotes({ view, latest }: { view: QualityFormatView; latest: QualityPoint }) {
  const failed = failureIsNewer(view.failure, latest.statsAt);
  if (!latest.partial && latest.nodeCount !== 0 && !failed) return null;
  return (
    <div className="flex flex-col gap-1 text-meta">
      {latest.partial ? <p className="text-warn">部分结果，未参与骤降判定。</p> : null}
      {latest.nodeCount === 0 ? <p className="text-warn">订阅没有解析到代理节点</p> : null}
      {failed && view.failure ? <FailureNote failure={view.failure} /> : null}
    </div>
  );
}

/** 内容质量摘要：节点大字、去重后/重复、统计时间、较上次变化与状态注记。 */
export function AggregateQualitySummary({
  view,
  now = Date.now(),
}: {
  view: QualityFormatView;
  now?: number;
}) {
  const latest = view.latest;
  if (!latest) return null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <div>
          <div className="text-hint text-dim">节点数</div>
          <div
            className={cn(
              'font-mono text-display font-semibold leading-[1.1] tabular-nums',
              latest.nodeCount === 0 ? 'text-warn' : 'text-text',
            )}
          >
            {formatNumber(latest.nodeCount)}
          </div>
        </div>
        <dl className="flex flex-wrap gap-x-6 gap-y-1">
          <StatItem label="去重后" title="去重后节点数" value={formatNumber(latest.dedupeCount)} />
          <StatItem
            label="重复"
            title="重复节点数（多余副本）"
            value={formatNumber(latest.duplicateCount)}
          />
        </dl>
      </div>
      <time
        className="text-meta text-muted"
        dateTime={latest.statsAt}
        title={formatDateTime(latest.statsAt)}
      >
        统计于 {formatRelative(latest.statsAt, now)}
      </time>
      <ChangeBlock view={view} latest={latest} />
      <SummaryNotes view={view} latest={latest} />
    </div>
  );
}
