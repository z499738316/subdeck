/**
 * 「最近运行」段（批次 3，02-ui §6.3）：最近 10 行（时间 · 状态 · 投递结果 · 编号）；
 * 行为整行按钮打开运行视图；三态（空 / 骨架 / 失败重试）。
 */
import * as React from 'react';
import { InlineError } from '@/components/common/inline-error';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';

export interface TriggerRecentRunsProps {
  runIds: number[];
  isLoading: boolean;
  isError: boolean;
  onRetry(): void;
  onOpenRun(runId: number): void;
}

interface RunRowInfo {
  status: string;
  delivery: { total: number; failed: number; skipped: number } | null;
}

function statusText(status: string | undefined): string {
  if (status === 'completed') return '完成';
  if (status === 'failed') return '失败';
  if (status === 'budget_exceeded') return '预算超限';
  if (status === 'aborted') return '中止';
  return '进行中';
}

function deliveryLine(delivery: { total: number; failed: number; skipped: number }): string {
  let text = `推送至 ${delivery.total} 个渠道`;
  if (delivery.failed > 0) text += ` · ${delivery.failed} 个失败`;
  if (delivery.skipped > 0) text += ` · ${delivery.skipped} 个跳过`;
  return text;
}

/** 行状态与投递汇总批量拉取（运行详情投影；60s 兜底由列表层承担）。 */
function useRunRowInfos(runIds: number[]): Record<number, RunRowInfo | undefined> {
  const [infos, setInfos] = React.useState<Record<number, RunRowInfo | undefined>>({});
  React.useEffect(() => {
    if (runIds.length === 0) return;
    let cancelled = false;
    void Promise.all(
      runIds.map(async (id) => {
        const response = await aiWorkbenchApi.runDetail(id);
        return {
          id,
          status: response.data.status,
          delivery: response.data.delivery,
        } satisfies { id: number } & RunRowInfo;
      }),
    ).then((entries) => {
      if (cancelled) return;
      setInfos(
        Object.fromEntries(
          entries.map((entry) => [entry.id, { status: entry.status, delivery: entry.delivery }]),
        ),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [runIds]);
  return infos;
}

export function TriggerRecentRuns({
  runIds,
  isLoading,
  isError,
  onRetry,
  onOpenRun,
}: TriggerRecentRunsProps): React.ReactElement {
  const infos = useRunRowInfos(runIds);
  return (
    <section aria-labelledby="trigger-recent-runs-title">
      <h3 id="trigger-recent-runs-title" className="text-sm font-medium text-text">
        最近运行
      </h3>
      <div className="mt-2 space-y-1">
        {isLoading ? (
          <div role="status" aria-busy="true" className="space-y-1">
            {[0, 1, 2].map((index) => (
              <div key={index} className="sd-skeleton h-8 w-full" />
            ))}
          </div>
        ) : isError ? (
          <InlineError message="运行记录读取失败" onRetry={onRetry} />
        ) : runIds.length === 0 ? (
          <p className="text-meta text-muted">还没有运行记录</p>
        ) : (
          runIds.map((runId) => (
            <button
              key={runId}
              type="button"
              data-testid="trigger-run-row"
              aria-label={`查看运行 #${runId}`}
              className="flex min-h-[44px] w-full flex-col items-start rounded-sm px-2 py-1 text-left hover:bg-surface-hover lg:min-h-[40px]"
              onClick={() => onOpenRun(runId)}
            >
              <span className="flex w-full items-center gap-2 text-meta">
                <span className="text-dim">#{runId}</span>
                <span>{statusText(infos[runId]?.status)}</span>
                {infos[runId]?.delivery ? (
                  <span className="text-muted">{deliveryLine(infos[runId]!.delivery!)}</span>
                ) : (
                  <span className="text-muted">未投递</span>
                )}
              </span>
            </button>
          ))
        )}
      </div>
    </section>
  );
}
