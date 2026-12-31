/**
 * 工作台页面布局视图（批次 4 收尾拆分，02-ui §4）：无权视图、页头、两列布局、
 * 抽屉挂载。状态编排留在页面文件，本组件只做组合（§4.3）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { AnnouncementRegions } from './connection-status';
import type { useAnnouncer } from './connection-status';
import { WorkbenchHeader } from './workbench-header';
import { WorkbenchRail } from './workbench-rail';
import { WorkbenchConversation } from './workbench-conversation';
import { WorkbenchDrawers } from './workbench-drawers';
import { WorkbenchOutputDrawers } from './workbench-output-drawers';
import type { useWorkbenchDrawers } from './use-workbench-drawers';
import type { RunStreamState } from './use-run-stream';
import type { PendingApprovals } from './use-pending-approvals';
import type { ConversationBundle } from './use-conversation';
import type { useComposerDraft } from './use-composer-draft';
import type { useProposalActions } from './use-proposal-actions';
import type { OutputListItem } from './use-outputs';
import {
  WorkbenchTriggerDrawers,
  prefillToComposer,
  useSchedulerEnabledState,
} from './workbench-trigger-drawers';

type ComposerApi = ReturnType<typeof useComposerDraft>;
type ProposalActionsApi = ReturnType<typeof useProposalActions>;
type DrawersApi = ReturnType<typeof useWorkbenchDrawers>;

export interface WorkbenchPageViewProps {
  announcer: ReturnType<typeof useAnnouncer>;
  pending: PendingApprovals & { refresh(): void };
  data: ConversationBundle;
  composer: ComposerApi;
  actions: ProposalActionsApi;
  drawers: DrawersApi;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  stream: RunStreamState & { reconnect(): void; stop(): void };
  conversationId: number | null;
  urlRunId: number | null;
  /** 地址参数写入（定位运行）。 */
  focusRun(runId: number | null): void;
  isRunning: boolean;
  sending: boolean;
  submitError: { message: string; action?: 'settings' | 'clear-reference' } | null;
  forbidden: boolean;
  highlightRunId: number | null;
  setHighlightRunId(id: number | null): void;
  onSend(): void;
  openConversation(id: number | null): void;
  /** 批次 3：触发器详情 / 运行视图编排（ai-workbench-page useTriggerViews）。 */
  triggers: {
    detailId: number | null;
    openDetail(trigger: unknown, entry?: HTMLElement | null): void;
    closeDetail(): void;
    runViewId: number | null;
    openRun(runId: number): void;
    closeRun(): void;
    detailEntryRef: React.RefObject<HTMLElement | null>;
  };
  /** M-7（N1 闭环）：待审批抽屉定位 trigger 来源运行 → 运行视图抽屉。 */
  onLocateTriggerRun(runId: number): void;
  /** M-7：判定运行行是否 trigger 来源（页面层查详情缓存）。 */
  isTriggerRun(runId: number): boolean;
  /** Phase 3 批 3：产出详情 / 深链编排（ai-workbench-page useOutputViews）。 */
  outputs: {
    detailId: number | null;
    openDetail(
      output: OutputListItem | number,
      entry?: HTMLElement | null,
      initialTab?: 'body' | 'draft',
    ): void;
    closeDetail(): void;
    detailEntryRef: React.RefObject<HTMLElement | null>;
  };
  /** 深链 output 参数（未登录往返五键之一）。 */
  urlOutputId: number | null;
  /** S1：关闭全部工作台抽屉层（预填 / 开关去对话 / 在对话中修改共用）。 */
  closeAll(): void;
  /** 完成提案「查看结果」同页 replace（S3：保留 conversation）。 */
  onOpenResult(key: 'trigger' | 'output', id: number | null, initialTab?: 'draft'): void;
}

/** 无权访问视图（01 §4.5：固定文案）。 */
function WorkbenchForbidden(): React.ReactElement {
  return (
    <div
      className="flex flex-col items-center justify-center gap-3 py-24"
      data-testid="workbench-forbidden"
    >
      <h1 className="text-lg font-semibold">无权访问 AI 工作台</h1>
      <p className="text-muted">当前登录没有访问权限</p>
      <Button variant="secondary" onClick={() => window.location.assign('#/')}>
        返回首页
      </Button>
    </div>
  );
}

/** ＋ 新建对话：空会话只聚焦输入框；否则清地址回新会话并聚焦。 */
function startNewConversation(
  isEmpty: boolean,
  openConversation: (id: number | null) => void,
  inputRef: React.RefObject<HTMLTextAreaElement | null>,
): void {
  if (isEmpty) {
    inputRef.current?.focus();
    return;
  }
  openConversation(null);
  inputRef.current?.focus();
}

/** 页头组合（批次 3 拆出守 60 行）：待审批 / 历史 / 工作台抽屉入口与新建对话。 */
function WorkbenchHeaderBar({
  view,
  isEmpty,
  onNewConversation,
}: {
  view: WorkbenchPageViewProps;
  isEmpty: boolean;
  onNewConversation(): void;
}): React.ReactElement {
  return (
    <WorkbenchHeader
      pendingCount={view.pending.count}
      pendingFailed={view.pending.loadFailed}
      isNewConversation={isEmpty}
      conversationId={view.conversationId}
      messages={view.data.messages}
      messagesLoading={view.data.messagesLoading}
      onOpenApprovals={view.drawers.openApprovals}
      approvalsButtonRef={view.drawers.approvalsButtonRef}
      onOpenHistory={view.drawers.openHistory}
      historyButtonRef={view.drawers.historyButtonRef}
      onOpenRail={view.drawers.openRail}
      railButtonRef={view.drawers.railButtonRef}
      onNewConversation={onNewConversation}
    />
  );
}

/** 主体区（规模拆分）：header + 时间线 + 右栏。 */
function WorkbenchMain({
  props,
  isEmpty,
}: {
  props: WorkbenchPageViewProps;
  isEmpty: boolean;
}): React.ReactElement {
  return (
    <>
      <WorkbenchHeaderBar
        view={props}
        isEmpty={isEmpty}
        onNewConversation={() =>
          startNewConversation(isEmpty, props.openConversation, props.inputRef)
        }
      />
      <div className="flex min-h-0 flex-1 gap-4">
        <WorkbenchConversation
          data={props.data}
          composer={props.composer}
          stream={props.stream}
          conversationId={props.conversationId}
          urlRunId={props.urlRunId}
          inputRef={props.inputRef}
          isRunning={props.isRunning}
          sending={props.sending}
          submitError={props.submitError}
          highlightRunId={props.highlightRunId}
          actions={props.actions}
          onOpenResult={props.onOpenResult}
          announce={props.announcer.announce}
          onSend={props.onSend}
        />
        <WorkbenchRail
          variant="rail"
          onOpenDetail={props.triggers.openDetail}
          onPrefill={prefillToComposer}
          onOpenOutput={props.outputs.openDetail}
          onOutputPrefill={prefillToComposer}
        />
      </div>
    </>
  );
}

/** 抽屉区（规模拆分）：待审批 / 历史 / 触发器详情与运行视图。 */
function WorkbenchDrawerArea({
  props,
  schedulerState,
}: {
  props: WorkbenchPageViewProps;
  schedulerState: boolean | null;
}): React.ReactElement {
  return (
    <>
      <WorkbenchDrawers
        drawers={props.drawers}
        pending={props.pending}
        conversationId={props.conversationId}
        focusRun={props.focusRun}
        openConversation={props.openConversation}
        announce={props.announcer.announce}
        inputRef={props.inputRef}
        setHighlightRunId={props.setHighlightRunId}
        onOpenDetail={props.triggers.openDetail}
        onPrefill={prefillToComposer}
        onOpenOutput={props.outputs.openDetail}
        onOutputPrefill={prefillToComposer}
        onLocateTriggerRun={props.onLocateTriggerRun}
        isTriggerRun={props.isTriggerRun}
      />
      <WorkbenchTriggerDrawers
        triggers={props.triggers}
        schedulerState={schedulerState}
        actions={props.actions}
        composer={props.composer}
        announcer={props.announcer}
        inputRef={props.inputRef}
        closeAll={props.closeAll}
      />
      <WorkbenchOutputDrawers
        outputs={props.outputs}
        urlOutputId={props.urlOutputId}
        schedulerState={schedulerState}
        composer={props.composer}
        announcer={props.announcer}
        inputRef={props.inputRef}
        railButtonRef={props.drawers.railButtonRef}
        closeAll={props.closeAll}
      />
    </>
  );
}

export function WorkbenchPageView(props: WorkbenchPageViewProps): React.ReactElement {
  const schedulerState = useSchedulerEnabledState();
  if (props.forbidden) return <WorkbenchForbidden />;
  const isEmpty =
    props.conversationId === null ||
    (props.data.messages.length === 0 && props.data.runs.length === 0);
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="page-ai">
      <AnnouncementRegions polite={props.announcer.polite} urgent={props.announcer.urgent} />
      {<WorkbenchMain props={props} isEmpty={isEmpty} />}
      <WorkbenchDrawerArea props={props} schedulerState={schedulerState} />
    </div>
  );
}
