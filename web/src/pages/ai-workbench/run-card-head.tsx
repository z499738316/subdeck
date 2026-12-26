/**
 * 运行卡片头部（批次 4 收尾拆分，02-ui §6.6）：标题、执行代理、状态、轮次/用时。
 * 拆分自 run-card.tsx（只挪结构，不改文案与 testid）。
 */
import * as React from 'react';
import { StatusChip } from '@/components/common/status-chip';
import type { AiWorkbenchRunView } from '@/lib/contracts/generated';
import { agentLabel, formatDuration, runStatusTone } from './workbench-model';
import type { LiveRunState } from './use-timeline-reducer';

export interface RunCardHeadProps {
  run: AiWorkbenchRunView;
  /** 事件派生的进行中状态（live）。 */
  display: LiveRunState | null;
}

export function RunCardHead({ run, display }: RunCardHeadProps): React.ReactElement {
  const isLive = run.status === 'running';
  const duration =
    run.finishedAt !== null && run.startedAt !== null
      ? Math.max(0, (run.finishedAt - run.startedAt) / 1000)
      : null;
  return (
    <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h2
        className="min-w-0 truncate text-base font-semibold"
        title={run.title === '' ? undefined : `运行 #${run.id} · ${run.title}`}
      >
        {run.title === '' ? `运行 #${run.id}` : `运行 #${run.id} · ${run.title}`}
      </h2>
      <div className="flex shrink-0 items-center gap-2 text-meta text-muted">
        <span>{agentLabel(run.agent)}</span>
        <StatusChip tone={runStatusTone(run.status)}>{run.statusLabel}</StatusChip>
        <span>
          {isLive
            ? `轮次 ${display?.rounds ?? run.usage.rounds} / ${display?.roundsLimit || run.usage.rounds || 10}`
            : duration !== null
              ? formatDuration(duration)
              : ''}
        </span>
      </div>
    </header>
  );
}
