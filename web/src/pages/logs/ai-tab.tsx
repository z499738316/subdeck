import type { AiUsageQuery } from '@/lib/contracts/generated';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageToolbar } from '@/components/common/page-toolbar';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SearchX } from 'lucide-react';
import { AiBudgetPanel } from './ai-budget-panel';
import { AiAggregatesTable } from './ai-aggregates-table';
import { AiChannelsTable } from './ai-channels-table';
import { AiKeyUsageSection } from './ai-key-usage-panel';
import {
  AiCallCards,
  AiCostCard,
  AiHolidayHint,
  AiTokenCards,
  AiTokenTrend,
  AiUnitCards,
} from './ai-usage-panels';
import { rangeLabel, TRAFFIC_RANGES } from './logs-labels';
import { useAiUsage, useTraffic } from './logs-queries';
import { enumParam, filterPatch, useLogsSearch, useTabRangeCleanup } from './logs-url';
import { RangeChips } from './range-chips';
import type { TrafficAi } from './traffic-model';

const SCOPES = ['aggregate', 'model', 'key', 'workbench'] as const;
const PERIODS = ['day', 'month'] as const;

function AiUsageToolbar({
  range,
  requests,
  fetching,
  onRange,
  onRefresh,
}: {
  range: string;
  requests: number | null;
  fetching: boolean;
  onRange: (value: string) => void;
  onRefresh: () => void;
}) {
  return (
    <PageToolbar ariaLabel="AI 用量筛选">
      <RangeChips value={range} options={TRAFFIC_RANGES} onChange={onRange} />
      <span className="text-meta text-muted">
        {requests === null ? '正在读取' : `共 ${requests.toLocaleString('zh-CN')} 次调用`}
      </span>
      <div className="flex-1" />
      <Button
        variant="secondary"
        size="lg"
        loading={fetching}
        disabled={fetching}
        onClick={onRefresh}
        aria-label="刷新 AI 用量"
      >
        <RefreshCw aria-hidden className="size-4" />
        刷新
      </Button>
    </PageToolbar>
  );
}

export function AiUsageTab() {
  const { params, patch } = useLogsSearch();
  const resolved = useTabRangeCleanup('ai', params, patch);
  const range = (resolved.range ?? '24h') as (typeof TRAFFIC_RANGES)[number];
  const scope = enumParam(params, 'budgetScope', SCOPES, 'aggregate');
  const period = enumParam(params, 'budgetPeriod', PERIODS, 'day');

  const traffic = useTraffic(range, resolved.owned);
  const usage = useAiUsage({ scope: scope as AiUsageQuery['scope'], period }, resolved.owned);

  const setScope = (value: (typeof SCOPES)[number]) =>
    patch({ budgetScope: value === 'aggregate' ? null : value });
  const setPeriod = (value: (typeof PERIODS)[number]) =>
    patch({ budgetPeriod: value === 'day' ? null : value });

  return (
    <div className="flex flex-col gap-6" data-testid="tab-ai">
      <AiUsageToolbar
        range={range}
        requests={traffic.data ? traffic.data.ai.requests : null}
        fetching={traffic.isFetching}
        onRange={(value) =>
          patch(filterPatch({ range: value === '24h' ? null : value, keyPage: null }))
        }
        onRefresh={() => void traffic.refetch()}
      />
      <AiBudgetPanel
        data={usage.data}
        loading={usage.isLoading}
        error={usage.isError ? usage.error : null}
        onRetry={() => void usage.refetch()}
        scope={scope}
        period={period}
        onScope={setScope}
        onPeriod={setPeriod}
      />
      {traffic.isLoading ? <LoadingState variant="chart" label="正在读取 AI 消耗" /> : null}
      {traffic.isError ? (
        <ErrorState
          title="AI 消耗加载失败"
          error={traffic.error}
          onRetry={() => void traffic.refetch()}
        />
      ) : null}
      {traffic.data ? (
        <AiUsageContent
          ai={traffic.data.ai}
          range={rangeLabel(traffic.data.range || range)}
          rangeValue={range}
          owned={resolved.owned}
          hasWorkbenchUsage={
            usage.data !== undefined &&
            usage.data.scope === 'workbench' &&
            usage.data.items.length > 0
          }
        />
      ) : null}
    </div>
  );
}

function AiUsageContent({
  ai,
  range,
  rangeValue,
  owned,
  hasWorkbenchUsage = false,
}: {
  ai: TrafficAi;
  range: string;
  rangeValue: '24h' | '7d' | '30d';
  owned: boolean;
  hasWorkbenchUsage?: boolean;
}) {
  if (ai.requests === 0) {
    return (
      <EmptyState
        icon={<SearchX aria-hidden className="size-6" />}
        title="还没有 AI 聚合调用"
        description={`${range}内没有记录到 AI 请求，切换时间范围或稍后再看。`}
      />
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 xl:grid-cols-2">
        <AiCostCard ai={ai} hasWorkbenchUsage={hasWorkbenchUsage} />
        <AiCallCards ai={ai} />
      </div>
      <AiHolidayHint ai={ai} />
      <AiTokenCards ai={ai} />
      <AiTokenTrend ai={ai} range={range} />
      <AiUnitCards ai={ai} />
      <AiAggregatesTable
        aggregates={ai.aggregates}
        unattributed={ai.unattributedAggregateRequests}
      />
      <AiKeyUsageSection range={rangeValue} aggregates={ai.aggregates} owned={owned} />
      <AiChannelsTable channels={ai.channels} range={rangeValue} />
      <p className="text-meta text-muted">
        当前窗口 {rangeValue}；Token 不含 count_tokens
        请求，费用为估算值，预算明细以「预算与限额」为准。
      </p>
    </div>
  );
}
