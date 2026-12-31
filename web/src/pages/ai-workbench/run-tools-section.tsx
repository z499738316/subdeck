/**
 * 运行卡片工具调用区（批次 4 收尾拆分，02-ui §6.6）：展开/收起详情、工具调用
 * 列表、能力未启用提示。拆分自 run-card.tsx（只挪结构，不改文案与 testid）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import type { AiWorkbenchRunView } from '@/lib/contracts/generated';
import { ToolCallList } from './run-card-parts';
import type { LiveRunState } from './use-timeline-reducer';
import type { ToolRow } from './use-run-stream';

export interface RunToolsSectionProps {
  run: AiWorkbenchRunView;
  display: LiveRunState | null;
  expanded: boolean;
  /** 展开切换 + 触发按需加载（原 onClick 两步）。 */
  onToggleExpanded(): void;
  tools: {
    rows: ToolRow[] | null;
    loading: boolean;
    failed: boolean;
    onRetry(): void;
  };
  onOpenSettings(panel: 'model' | 'capabilities'): void;
}

/** 是否有工具调用（进行中看事件派生行，历史看 usage 计数）。 */
function hasToolCallsOf(run: AiWorkbenchRunView, display: LiveRunState | null): boolean {
  return run.status === 'running' ? (display?.toolRows.length ?? 0) > 0 : run.usage.toolCalls > 0;
}

/** 成功/失败计数（历史运行按 usage 总数减失败）。 */
function countsOf(
  run: AiWorkbenchRunView,
  display: LiveRunState | null,
): { success: number; fail: number } {
  const isLive = run.status === 'running';
  const success = isLive
    ? (display?.toolRows.filter((row) => row.ok === true).length ?? 0)
    : run.usage.toolCalls - (display?.toolRows.filter((row) => row.ok === false).length ?? 0);
  const fail = isLive ? (display?.toolRows.filter((row) => row.ok === false).length ?? 0) : 0;
  return { success, fail };
}

/** 能力未启用：任一工具行失败原因包含「能力未启用」。 */
function hasCapabilityDisabledOf(display: LiveRunState | null): boolean {
  return (display?.toolRows ?? []).some(
    (row) => row.failure !== null && row.failure.includes('能力未启用'),
  );
}

export function RunToolsSection({
  run,
  display,
  expanded,
  onToggleExpanded,
  tools,
  onOpenSettings,
}: RunToolsSectionProps): React.ReactElement | null {
  const isLive = run.status === 'running';
  const hasToolCalls = hasToolCallsOf(run, display);
  if (!hasToolCalls) return null;
  const { success, fail } = countsOf(run, display);
  return (
    <div>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggleExpanded}
        className="mt-2 w-full rounded-sm px-1 py-1 text-left text-meta text-muted hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-focus-ring max-lg:min-h-[var(--tap-min)]"
        data-testid="run-tools-toggle"
      >
        {expanded ? '收起详情' : '展开详情'} · 调用工具{' '}
        {hasToolCalls ? (isLive ? (display?.toolRows.length ?? 0) : run.usage.toolCalls) : 0} 次 ·
        轮次 {display?.rounds ?? run.usage.rounds} /{' '}
        {display?.roundsLimit || run.usage.rounds || 10}
        {expanded ? ` · 成功 ${success} · 失败 ${fail}` : ''}
      </button>
      {expanded ? (
        <ToolCallList
          rows={isLive ? (display?.toolRows ?? []) : (tools.rows ?? [])}
          loading={!isLive && tools.loading}
          failed={!isLive && tools.failed}
          onRetry={tools.onRetry}
        />
      ) : null}
      {hasCapabilityDisabledOf(display) ? (
        <p className="mb-2 mt-1 text-meta text-muted" data-testid="capability-disabled-hint">
          写操作能力默认关闭
          <Button
            variant="link"
            size="sm"
            className="ml-1 px-0"
            onClick={() => onOpenSettings('capabilities')}
            data-testid="capability-go-settings"
          >
            去设置
          </Button>
        </p>
      ) : null}
    </div>
  );
}
