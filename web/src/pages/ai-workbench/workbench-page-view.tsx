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
import type { useWorkbenchDrawers } from './use-workbench-drawers';
import type { RunStreamState } from './use-run-stream';
import type { PendingApprovals } from './use-pending-approvals';
import type { ConversationBundle } from './use-conversation';
import type { useComposerDraft } from './use-composer-draft';
import type { useProposalActions } from './use-proposal-actions';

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

export function WorkbenchPageView(props: WorkbenchPageViewProps): React.ReactElement {
  if (props.forbidden) return <WorkbenchForbidden />;
  const isEmpty =
    props.conversationId === null ||
    (props.data.messages.length === 0 && props.data.runs.length === 0);
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="page-ai">
      <AnnouncementRegions polite={props.announcer.polite} urgent={props.announcer.urgent} />
      <WorkbenchHeader
        pendingCount={props.pending.count}
        pendingFailed={props.pending.loadFailed}
        isNewConversation={isEmpty}
        onOpenApprovals={props.drawers.openApprovals}
        approvalsButtonRef={props.drawers.approvalsButtonRef}
        onOpenHistory={props.drawers.openHistory}
        historyButtonRef={props.drawers.historyButtonRef}
        onOpenRail={props.drawers.openRail}
        railButtonRef={props.drawers.railButtonRef}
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
          onSend={props.onSend}
        />
        <WorkbenchRail variant="rail" />
      </div>
      <WorkbenchDrawers
        drawers={props.drawers}
        pending={props.pending}
        conversationId={props.conversationId}
        focusRun={props.focusRun}
        openConversation={props.openConversation}
        announce={props.announcer.announce}
        inputRef={props.inputRef}
        setHighlightRunId={props.setHighlightRunId}
      />
    </div>
  );
}
