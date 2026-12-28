/**
 * 触发器详情抽屉的正文区（批次 3，02-ui §6）：不存在空视图 / 失败 / 骨架 /
 * 未开启提示 + 定义列表 + 最近运行。壳（标题、状态芯片、底部按钮）在
 * trigger-detail-drawer.tsx。
 */
import * as React from 'react';
import { InlineError } from '@/components/common/inline-error';
import { EmptyState } from '@/components/common/empty-state';
import { TriggerDetailFields } from './trigger-detail-fields';
import { TriggerRecentRuns } from './trigger-recent-runs';
import type { TriggerDetail } from './use-triggers';

export interface TriggerDetailBodyProps {
  data: TriggerDetail | undefined;
  isLoading: boolean;
  isMissing: boolean;
  isError: boolean;
  schedulerEnabled: boolean | null;
  onRetry(): void;
  runIds: number[];
  runsLoading: boolean;
  runsError: boolean;
  onRetryRuns(): void;
  onOpenRun(runId: number): void;
}

function DetailSkeleton(): React.ReactElement {
  return (
    <div role="status" aria-busy="true" className="space-y-3 pt-2">
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className="sd-skeleton h-5 w-full" />
      ))}
    </div>
  );
}

function SchedulerOffHint(): React.ReactElement {
  return (
    <p className="flex items-center gap-1.5 text-meta text-warn">
      <span aria-hidden className="inline-block size-1.5 rounded-full bg-warn" />
      自动运行未开启
      <a
        href="#/settings?section=ai-workbench&panel=automation"
        className="text-meta text-text underline decoration-border underline-offset-2"
      >
        去开启
      </a>
    </p>
  );
}

export function TriggerDetailBody(props: TriggerDetailBodyProps): React.ReactElement {
  if (props.isMissing) {
    return (
      <EmptyState
        compact
        title="触发器不存在"
        description="可能已被删除"
        testId="trigger-not-found"
      />
    );
  }
  if (props.isLoading || !props.data) {
    return props.isError ? (
      <InlineError message="触发器读取失败" onRetry={props.onRetry} />
    ) : (
      <DetailSkeleton />
    );
  }
  return (
    <div className="space-y-4">
      {props.schedulerEnabled === false ? <SchedulerOffHint /> : null}
      <TriggerDetailFields detail={props.data} />
      <TriggerRecentRuns
        runIds={props.runIds}
        isLoading={props.runsLoading}
        isError={props.runsError}
        onRetry={props.onRetryRuns}
        onOpenRun={props.onOpenRun}
      />
    </div>
  );
}
