import * as React from 'react';
import type { Aggregate, RuleFormat } from '@/pages/aggregates/aggregate-types';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/common/inline-error';
import { errorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { useAggregateDetailQuery } from './aggregate-detail-query';
import { AggregateQualitySummary } from './aggregate-quality-summary';
import { AggregateQualityDistribution } from './aggregate-quality-distribution';
import { AggregateQualityTrend } from './aggregate-quality-trend';
import {
  defaultQualityFormat,
  failureAtLabel,
  failureLabel,
  failureQualityFormat,
  formatLabel,
  qualityState,
  type QualityFailure,
  type QualityFormatView,
  type QualityPoint,
  type QualityState,
} from './aggregate-quality-model';

const TITLE_ID = 'aggregate-content-quality-title';

function FormatSwitch({
  options,
  value,
  onChange,
}: {
  options: QualityFormatView[];
  value: string;
  onChange: (format: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label="统计格式" className="flex flex-wrap gap-2">
      {options.map((option) => {
        const checked = option.format === value;
        return (
          <label
            key={option.format}
            className={cn(
              'relative flex h-10 min-w-20 cursor-pointer items-center justify-center rounded-sm border px-3 text-label font-medium max-lg:h-11',
              'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus',
              checked
                ? 'border-accent-border bg-surface-raised text-text'
                : 'border-border bg-surface-sunken text-muted hover:text-text',
            )}
          >
            {checked ? (
              <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-accent" />
            ) : null}
            <input
              type="radio"
              name="aggregate-quality-format"
              value={option.format}
              checked={checked}
              className="sr-only"
              onChange={() => onChange(option.format)}
            />
            <span>{formatLabel(option.format)}</span>
          </label>
        );
      })}
    </div>
  );
}

function QualityHeader({
  options,
  activeFormat,
  fetching,
  onSelect,
  onRefresh,
}: {
  options: QualityFormatView[];
  activeFormat: string;
  fetching: boolean;
  onSelect: (format: string) => void;
  onRefresh: () => void;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 id={TITLE_ID} className="text-body font-semibold text-text">
          内容质量
        </h3>
        <p className="text-meta text-muted">解析聚合输出，只保留计数。</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {options.length > 1 ? (
          <FormatSwitch options={options} value={activeFormat} onChange={onSelect} />
        ) : activeFormat ? (
          <span className="font-mono text-meta text-muted">{formatLabel(activeFormat)}</span>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          aria-label="刷新统计"
          title="只读刷新，不重新计算"
          loading={fetching}
          onClick={onRefresh}
        >
          刷新
        </Button>
      </div>
    </div>
  );
}

function QualityLoading() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-3">
      <span className="sr-only">正在加载内容质量</span>
      <div className="flex flex-wrap items-end gap-6">
        {[0, 1, 2].map((index) => (
          <div key={index}>
            <div className="sd-skeleton h-3 w-12 rounded-sm bg-surface-active" />
            <div className="sd-skeleton mt-1 h-9 w-20 rounded-sm bg-surface-active" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="sd-skeleton h-6 rounded-sm bg-surface-active" />
        ))}
      </div>
      <div className="sd-skeleton h-[150px] rounded-sm bg-surface-active md:h-[180px]" />
    </div>
  );
}

function NoticeBlock({ title, description }: { title: string; description: string }) {
  return (
    <div
      role="status"
      className="rounded-[10px] border border-border-soft bg-surface-sunken px-3 py-3"
    >
      <p className="text-body font-medium text-text">{title}</p>
      <p className="mt-1 text-meta text-muted">{description}</p>
    </div>
  );
}

function FailureOnly({ failure }: { failure: QualityFailure }) {
  const at = failureAtLabel(failure.at);
  return (
    <div
      role="status"
      className="rounded-[10px] border border-border-soft bg-surface-sunken px-3 py-3"
    >
      <p className="text-body font-medium text-warn">
        最近统计失败：{failureLabel(failure.category)} ·{' '}
        <time dateTime={failure.at} title={at}>
          {at}
        </time>
      </p>
      <p className="mt-1 text-meta text-muted">暂无可用统计。生成成功一次后重新统计。</p>
    </div>
  );
}

function StateBody({
  state,
  active,
  error,
  onRetry,
}: {
  state: QualityState;
  active: QualityFormatView | null | undefined;
  error: string;
  onRetry: () => void;
}) {
  if (state === 'loading') return <QualityLoading />;
  if (state === 'error')
    return <InlineError message={`统计读取失败：${error}`} onRetry={onRetry} />;
  if (active?.failure) return <FailureOnly failure={active.failure} />;
  if (state === 'pending') {
    return <NoticeBlock title="统计将在生成后几秒内出现" description="刷新可读取最新结果。" />;
  }
  if (state === 'unsupported') {
    return (
      <NoticeBlock
        title="该格式暂不支持解析"
        description="仅统计 mihomo 与 sing-box；公开链接内容不受影响。"
      />
    );
  }
  return (
    <NoticeBlock
      title="暂无统计"
      description="mihomo / sing-box 链接成功拉取后自动统计；其他格式暂不支持解析。"
    />
  );
}

function ReadyContent({
  view,
  latest,
  refetchFailed,
}: {
  view: QualityFormatView;
  latest: QualityPoint;
  refetchFailed: boolean;
}) {
  return (
    <div className="flex flex-col">
      <AggregateQualitySummary view={view} />
      {latest.nodeCount > 0 ? (
        <AggregateQualityDistribution
          protocols={latest.protocolCounts}
          regions={latest.regionCounts}
          total={latest.nodeCount}
          partial={latest.partial}
        />
      ) : null}
      <AggregateQualityTrend trend={view.trend} />
      {refetchFailed ? (
        <p role="status" className="mt-3 text-meta text-warn">
          统计刷新失败：显示上次结果。
        </p>
      ) : null}
    </div>
  );
}

/** 订阅链接弹窗内的内容质量区（4.9.0）：只读展示，与内容快照共享一次聚合详情读取。 */
export function AggregateContentQualitySection({
  aggregate,
}: {
  aggregate: Aggregate;
  formats: RuleFormat[];
}) {
  const query = useAggregateDetailQuery(aggregate.id);
  const [selectedFormat, setSelectedFormat] = React.useState<string | null>(null);
  const formats = query.data?.data?.quality?.formats ?? [];
  const available = formats.filter((view) => Boolean(view.latest));
  const active =
    available.find((view) => view.format === selectedFormat) ??
    defaultQualityFormat(formats) ??
    failureQualityFormat(formats);
  const latest = active?.latest ?? null;
  const state = qualityState({
    isPending: query.isPending,
    isError: query.isError,
    hasData: Boolean(query.data),
    latest,
    contentCache: query.data?.data?.contentCache,
  });
  const refresh = () => void query.refetch();
  return (
    <section
      aria-labelledby={TITLE_ID}
      data-testid="aggregate-content-quality"
      className="border-t border-border-soft pt-4"
    >
      <QualityHeader
        options={available}
        activeFormat={active?.format ?? ''}
        fetching={query.isFetching}
        onSelect={setSelectedFormat}
        onRefresh={refresh}
      />
      <div className="mt-3">
        {state === 'ready' && active && latest ? (
          <ReadyContent
            view={active}
            latest={latest}
            refetchFailed={query.isError && Boolean(query.data)}
          />
        ) : (
          <StateBody
            state={state}
            active={active}
            error={query.isError ? errorMessage(query.error) : ''}
            onRetry={refresh}
          />
        )}
      </div>
    </section>
  );
}
