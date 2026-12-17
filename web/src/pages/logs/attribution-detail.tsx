import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { TruncationNote } from '@/components/common/truncation-note';
import { useAccessLogAttribution } from './logs-queries';
import { AttributionAttemptTimeline } from './attribution-attempt-timeline';
import { AttributionCandidateList } from './attribution-candidate-list';
import { AttributionFinalSection } from './attribution-final-section';
import { AttributionRequestSection } from './attribution-request-section';
import { isAttributionNotFound, truncationLine, type AttributionData } from './attribution-model';

function AttributionErrorState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (isAttributionNotFound(error)) {
    return (
      <ErrorState
        compact
        title="日志不存在或超过保留期"
        message="请调整时间范围或刷新列表。"
        noRetry
      />
    );
  }
  return <ErrorState compact title="归因读取失败" error={error} onRetry={onRetry} />;
}

export function AttributionContent({ data }: { data: AttributionData }) {
  if (!data.available) {
    const legacy = data.reason === 'legacy';
    return (
      <EmptyState
        compact
        testId="attribution-legacy"
        title="历史日志无归因轨迹"
        description={
          legacy
            ? '该请求记录较早，没有候选与尝试数据；下方日志字段仍可查看。'
            : '没有可用的归因数据。'
        }
      />
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {data.truncated ? (
        <TruncationNote testId="attribution-truncated">
          <span>归因记录超出上限，只显示部分候选或尝试；最终结果与总数保留。</span>
          <span className="block">{truncationLine(data)}</span>
        </TruncationNote>
      ) : null}
      <AttributionRequestSection request={data.request} />
      <AttributionFinalSection final={data.final} />
      <AttributionCandidateList candidates={data.candidates} total={data.candidatesTotal} />
      <AttributionAttemptTimeline
        attempts={data.attempts}
        candidates={data.candidates}
        total={data.attemptsTotal}
      />
    </div>
  );
}

export function AttributionSection({ logId }: { logId: number }) {
  const query = useAccessLogAttribution(logId);
  return (
    <section
      data-testid="attribution-section"
      aria-labelledby="attribution-section-title"
      className="flex min-w-0 flex-col gap-3"
    >
      <h2 id="attribution-section-title" className="text-label font-semibold text-text">
        失败链路归因
      </h2>
      {query.isPending ? (
        <LoadingState variant="table" rows={3} label="正在读取归因" />
      ) : query.isError ? (
        <AttributionErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : query.data ? (
        <AttributionContent data={query.data} />
      ) : null}
    </section>
  );
}

export const AttributionDetail = AttributionSection;
export default AttributionSection;
