/**
 * 运行卡片外壳（批次 4，02-ui §6.6）：头部、折叠行、正文编排、定位高亮。
 * 进行中运行的内容来自事件派生状态（use-run-stream），历史运行取接口数据。
 * 头部与工具区拆分在 run-card-head.tsx / run-tools-section.tsx，工具加载在
 * use-run-tools.ts（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import type { AiWorkbenchRunView } from '@/lib/contracts/generated';
import { StreamingBlock } from './timeline-messages';
import {
  DiagnosisBlock,
  RunDetailDialog,
  RunOutcomeBlock,
  parseDiagnosis,
  type DiagnosisData,
} from './run-card-parts';
import { RunCardHead } from './run-card-head';
import { RunToolsSection } from './run-tools-section';
import { useRunTools } from './use-run-tools';
import type { LiveRunState } from './use-timeline-reducer';

export interface RunCardProps {
  run: AiWorkbenchRunView;
  /** 事件派生的进行中状态（run.status === 'running' 时优先）。 */
  live: LiveRunState | null;
  diagnosis: DiagnosisData | null;
  /** 定位高亮（从待审批抽屉跳转）。 */
  highlighted: boolean;
  cardRef?: React.Ref<HTMLElement>;
  onRetryRun(input: string): void;
  onOpenSettings(panel: 'model' | 'capabilities'): void;
  /** 触发器来源变体（批次 3，02-ui §7.3）：无「重试」、带「下次触发」。 */
  triggerSource?: boolean;
  nextFire?: string | null;
  /** Phase 4 批 6：运行卡片内计划区（渲染在 RunOutcomeBlock 之后）。 */
  children?: React.ReactNode;
}

function useRunCardState(
  run: AiWorkbenchRunView,
  live: LiveRunState | null,
): {
  expanded: boolean;
  setExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  detailOpen: boolean;
  setDetailOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isLive: boolean;
  display: LiveRunState | null;
} {
  const [expanded, setExpanded] = React.useState(false);
  const [detailOpen, setDetailOpen] = React.useState(false);
  const isLive = run.status === 'running';
  return {
    expanded,
    setExpanded,
    detailOpen,
    setDetailOpen,
    isLive,
    display: isLive && live !== null ? live : null,
  };
}

function RunCardTools({
  run,
  display,
  expanded,
  setExpanded,
  tools,
  onOpenSettings,
}: {
  run: AiWorkbenchRunView;
  display: LiveRunState | null;
  expanded: boolean;
  setExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  tools: ReturnType<typeof useRunTools>;
  onOpenSettings: RunCardProps['onOpenSettings'];
}): React.ReactElement {
  return (
    <RunToolsSection
      run={run}
      display={display}
      expanded={expanded}
      onToggleExpanded={() => {
        setExpanded((previous) => !previous);
        tools.loadTools();
      }}
      tools={{
        rows: tools.toolRows,
        loading: tools.toolsLoading,
        failed: tools.toolsFailed,
        onRetry: tools.loadTools,
      }}
      onOpenSettings={onOpenSettings}
    />
  );
}

export function RunCard({
  run,
  live,
  diagnosis,
  highlighted,
  cardRef,
  onRetryRun,
  onOpenSettings,
  triggerSource = false,
  nextFire = null,
  children = null,
}: RunCardProps): React.ReactElement {
  const { expanded, setExpanded, detailOpen, setDetailOpen, isLive, display } = useRunCardState(
    run,
    live,
  );
  const tools = useRunTools(run.id);
  return (
    <article
      ref={cardRef}
      tabIndex={-1}
      aria-label={`运行 #${run.id} · ${run.title === '' ? '' : run.title}`}
      data-testid="run-card"
      data-run-id={run.id}
      className={`mb-3 rounded-md border bg-surface-raised p-4 focus-visible:outline-2 focus-visible:outline-focus-ring ${
        highlighted ? 'border-accent' : 'border-border'
      }`}
    >
      <RunCardHead run={run} display={display} />
      <RunCardTools
        run={run}
        display={display}
        expanded={expanded}
        setExpanded={setExpanded}
        tools={tools}
        onOpenSettings={onOpenSettings}
      />
      {isLive && (display?.text ?? '') !== '' ? (
        <StreamingBlock text={display?.text ?? ''} />
      ) : null}
      {diagnosis !== null ? <DiagnosisBlock data={diagnosis} /> : null}
      <RunOutcomeBlock
        run={run}
        hasCapabilityDisabled={false}
        onRetry={() => onRetryRun('')}
        onOpenDetail={() => setDetailOpen(true)}
        triggerSource={triggerSource}
        nextFire={nextFire}
      />
      {children}
      <RunDetailDialog run={run} open={detailOpen} onOpenChange={setDetailOpen} />
    </article>
  );
}

export { parseDiagnosis };
