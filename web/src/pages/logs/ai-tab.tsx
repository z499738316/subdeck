import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SearchX } from 'lucide-react';
import { AiBudgetPanel } from './ai-budget-panel';
import { AiChannelsTable } from './ai-channels-table';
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
import { enumParam, useLogsSearch } from './logs-url';
import { RangeChips } from './range-chips';
import type { TrafficAi } from './traffic-model';

const SCOPES = ['aggregate', 'model'] as const;
const PERIODS = ['day', 'month'] as const;

export function AiUsageTab() {
  const { params, patch } = useLogsSearch();
  const range = enumParam(params, 'range', TRAFFIC_RANGES, '24h');
  const scope = enumParam(params, 'budgetScope', SCOPES, 'aggregate');
  const period = enumParam(params, 'budgetPeriod', PERIODS, 'day');

  const traffic = useTraffic(range);
  const usage = useAiUsage({ scope, period });

  const setScope = (value: (typeof SCOPES)[number]) =>
    patch({ budgetScope: value === 'aggregate' ? null : value });
  const setPeriod = (value: (typeof PERIODS)[number]) =>
    patch({ budgetPeriod: value === 'day' ? null : value });

  return (
    <div className="flex flex-col gap-3" data-testid="tab-ai">
      <RangeChips
        value={range}
        options={TRAFFIC_RANGES}
        onChange={(value) => patch({ range: value === '24h' ? null : value })}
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
        />
      ) : null}
    </div>
  );
}

function AiUsageContent({
  ai,
  range,
  rangeValue,
}: {
  ai: TrafficAi;
  range: string;
  rangeValue: string;
}) {
  if (ai.requests === 0) {
    return (
      <EmptyState
        icon={<SearchX aria-hidden className="size-6" />}
        title="还没有 AI 网关调用"
        description={`${range}内没有记录到 AI 请求，切换时间范围或稍后再看。`}
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 xl:grid-cols-2">
        <AiCostCard ai={ai} />
        <AiCallCards ai={ai} />
      </div>
      <AiHolidayHint ai={ai} />
      <AiTokenCards ai={ai} />
      <AiTokenTrend ai={ai} range={range} />
      <AiUnitCards ai={ai} />
      <AiChannelsTable channels={ai.channels} />
      <p className="text-meta text-muted">
        当前窗口 {rangeValue}；Token 不含 count_tokens
        请求，费用为估算值，预算明细以「预算与限额」为准。
      </p>
    </div>
  );
}
