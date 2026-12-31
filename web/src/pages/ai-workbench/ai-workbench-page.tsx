/**
 * AI 工作台单页（批次 4 主页面，02-ui §4）：状态编排（地址参数、查询、发送、
 * 事件流、抽屉开关），布局组合在 workbench-page-view（§4.3）。页面文件只做组合。
 */
import * as React from 'react';
import { useWorkbenchUrl } from './use-workbench-url';
import { useConversationData } from './use-conversation';
import { usePendingApprovals } from './use-pending-approvals';
import { useProposalActions } from './use-proposal-actions';
import { useComposerDraft } from './use-composer-draft';
import { useAnnouncer } from './connection-status';
import { useWorkbenchDrawers } from './use-workbench-drawers';
import { useWorkbenchSendMessage } from './use-send-message';
import { useWorkbenchStream } from './use-workbench-stream';
import { WorkbenchPageView } from './workbench-page-view';
import { useOutputViews } from './use-output-views';
import {
  useTriggerPrefillBridge,
  useTriggerRunLocator,
  useTriggerViews,
} from './use-trigger-views';

/** S1：关闭全部工作台抽屉层（工作台抽屉 / 触发器详情 / 运行视图 / 产出详情；深链参数 replace 清参）。 */
function useCloseAllLayers(
  drawers: ReturnType<typeof useWorkbenchDrawers>,
  triggers: ReturnType<typeof useTriggerViews>,
  outputs: ReturnType<typeof useOutputViews>,
): () => void {
  return React.useCallback(() => {
    drawers.setRailOpen(false);
    triggers.closeDetail();
    triggers.closeRun();
    outputs.closeDetail();
  }, [drawers, outputs, triggers]);
}

/** 运行流状态（当前运行 + 提案事件刷新待审批计数，60s 轮询兜底保留）。 */
function useActiveRunStream(
  data: ReturnType<typeof useConversationData>,
  pending: ReturnType<typeof usePendingApprovals>,
  announcer: ReturnType<typeof useAnnouncer>,
): ReturnType<typeof useWorkbenchStream> {
  const activeRun = data.runs.find((run) => run.status === 'running') ?? null;
  return useWorkbenchStream({
    activeRun,
    reload: data.reload,
    onProposalCreated: pending.refresh,
    announce: announcer.announce,
  });
}

function useOpenResultHandler(
  outputs: ReturnType<typeof useOutputViews>,
  url: ReturnType<typeof useWorkbenchUrl>,
): (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => void {
  return React.useCallback(
    (key: 'trigger' | 'output', id: number | null, initialTab?: 'draft') => {
      if (key === 'output' && initialTab === 'draft' && id !== null) {
        outputs.openDetail(id, null, 'draft');
      }
      url.openResult(key, id);
    },
    [outputs, url],
  );
}

export default function AiWorkbenchPage(): React.ReactElement {
  const url = useWorkbenchUrl();
  const announcer = useAnnouncer();
  const pending = usePendingApprovals(announcer.announce);
  const data = useConversationData(url.conversationId);
  const composer = useComposerDraft(url.conversationId);
  const actions = useProposalActions(announcer.announce);
  const inputRef = React.useRef<HTMLTextAreaElement | null>(null);
  const drawers = useWorkbenchDrawers();
  const triggers = useTriggerViews(url);
  const outputs = useOutputViews(url);
  const closeAllLayers = useCloseAllLayers(drawers, triggers, outputs);
  useTriggerPrefillBridge(composer, inputRef, closeAllLayers, announcer.announce);
  const [highlightRunId, setHighlightRunId] = React.useState<number | null>(null);
  // M-7（N1 闭环）：待审批抽屉定位 trigger 来源运行 → 运行视图抽屉（hook 见 use-trigger-views）。
  const { isTriggerRun, onLocateTriggerRun } = useTriggerRunLocator(data.runs, triggers);
  const message = useWorkbenchSendMessage({
    conversationId: url.conversationId,
    composer,
    reload: data.reload,
    selectConversation: url.selectConversation,
  });
  const isRunning = data.runs.some((run) => run.status === 'running');
  const stream = useActiveRunStream(data, pending, announcer);
  const openResult = useOpenResultHandler(outputs, url);
  return (
    <WorkbenchPageView
      announcer={announcer}
      pending={pending}
      data={data}
      composer={composer}
      actions={actions}
      drawers={drawers}
      inputRef={inputRef}
      stream={stream}
      conversationId={url.conversationId}
      urlRunId={url.runId}
      focusRun={url.focusRun}
      isRunning={isRunning}
      sending={message.sending}
      submitError={message.submitError}
      forbidden={message.forbidden}
      highlightRunId={highlightRunId}
      setHighlightRunId={setHighlightRunId}
      onSend={() => void message.send()}
      openConversation={message.openConversation}
      triggers={triggers}
      onLocateTriggerRun={onLocateTriggerRun}
      isTriggerRun={isTriggerRun}
      outputs={outputs}
      urlOutputId={url.outputId}
      closeAll={closeAllLayers}
      onOpenResult={openResult}
    />
  );
}
