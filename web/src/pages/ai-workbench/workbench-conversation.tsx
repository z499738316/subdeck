/**
 * 对话区接线（批次 4 收尾拆分，02-ui §6.2/§6.3）：滚动容器 + 输入区 props 组装 +
 * 时间线子项；预填与示例回填在此收口。拆分自 ai-workbench-page.tsx（只挪结构）。
 */
import * as React from 'react';
import { ConversationTimeline } from './conversation-timeline';
import type { ComposerProps } from './composer';
import { WorkbenchTimelineItems } from './timeline-group';
import type { ConversationBundle } from './use-conversation';
import type { RunStreamState } from './use-run-stream';
import type { useComposerDraft } from './use-composer-draft';
import type { useProposalActions } from './use-proposal-actions';

type ComposerApi = ReturnType<typeof useComposerDraft>;
type ProposalActionsApi = ReturnType<typeof useProposalActions>;

/** 组装输入区 props（02-ui §6.2 的页面接线；显式传参，无全局单例）。 */
function buildComposerProps(deps: {
  composer: ComposerApi;
  stream: RunStreamState & { reconnect(): void; stop(): void };
  isRunning: boolean;
  sending: boolean;
  submitError: { message: string; action?: 'settings' | 'clear-reference' } | null;
  onSend(): void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}): ComposerProps {
  const { composer, stream, isRunning, sending, submitError, onSend, inputRef } = deps;
  return {
    draft: composer.draft,
    onDraftChange: composer.setDraft,
    reference: composer.reference,
    onReferenceRemove: () => composer.setReference(null),
    running: isRunning,
    modelConfigured: true,
    submitting: sending,
    error: submitError,
    phase: stream.phase,
    resumed: stream.resumed,
    onReconnect: stream.reconnect,
    onSend,
    onStop: stream.stop,
    inputRef,
  };
}

export interface WorkbenchConversationProps {
  data: ConversationBundle;
  composer: ComposerApi;
  stream: RunStreamState & { reconnect(): void; stop(): void };
  /** 当前会话 id（未选中为 null：用于空态判定与定位）。 */
  conversationId: number | null;
  /** 地址里的 run 定位（高亮）。 */
  urlRunId: number | null;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  isRunning: boolean;
  sending: boolean;
  submitError: { message: string; action?: 'settings' | 'clear-reference' } | null;
  highlightRunId: number | null;
  actions: ProposalActionsApi;
  onOpenResult?: (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void;
  announce: (text: string, urgent?: boolean) => void;
  onSend(): void;
}

function makeTimelineHandlers(
  composer: ComposerApi,
  inputRef: React.RefObject<HTMLTextAreaElement | null>,
): {
  prefill: (prefix: string, reference: { type: string; id: string; label: string } | null) => void;
  onExample: (text: string) => void;
} {
  return {
    prefill: (prefix, reference) => {
      composer.prefill({ prefix, reference });
      inputRef.current?.focus();
    },
    onExample: (text) => {
      if (composer.draft.trim() === '') composer.setDraft(text);
      inputRef.current?.focus();
    },
  };
}

export function WorkbenchConversation({
  data,
  composer,
  stream,
  conversationId,
  urlRunId,
  inputRef,
  isRunning,
  sending,
  submitError,
  highlightRunId,
  actions,
  onOpenResult,
  announce,
  onSend,
}: WorkbenchConversationProps): React.ReactElement {
  const isEmpty = conversationId === null || (data.messages.length === 0 && data.runs.length === 0);
  const { prefill, onExample } = makeTimelineHandlers(composer, inputRef);
  const runById = new Map(data.runs.map((run) => [run.id, run]));
  return (
    <ConversationTimeline
      loading={data.isLoading}
      failed={data.messagesFailed}
      isEmpty={isEmpty && !data.isLoading}
      errorMessage=""
      composerProps={buildComposerProps({
        composer,
        stream,
        isRunning,
        sending,
        submitError,
        onSend,
        inputRef,
      })}
      inputRef={inputRef}
      onReload={data.reload}
      onExample={onExample}
    >
      <WorkbenchTimelineItems
        data={data}
        runById={runById}
        live={stream.live}
        urlRunId={urlRunId}
        highlightRunId={highlightRunId}
        composer={composer}
        inputRef={inputRef}
        actions={actions}
        onPrefill={prefill}
        onOpenResult={onOpenResult}
        announce={announce}
      />
    </ConversationTimeline>
  );
}
