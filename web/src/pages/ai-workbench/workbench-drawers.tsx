/**
 * 抽屉区接线（批次 4 收尾拆分，02-ui §6.8）：工作台侧栏抽屉、历史对话抽屉、
 * 待审批抽屉的挂载与回调（定位、删除、打开）。拆分自 ai-workbench-page.tsx。
 */
import * as React from 'react';
import { SideDrawer } from '@/components/common/side-drawer';
import { aiWorkbenchApi } from '@/lib/api/ai-workbench';
import { ApprovalsDrawer } from './approvals-drawer';
import { HistoryDrawer } from './history-drawer';
import { WorkbenchRail } from './workbench-rail';
import type { useWorkbenchDrawers } from './use-workbench-drawers';
import type { PendingApprovals } from './use-pending-approvals';

type DrawersApi = ReturnType<typeof useWorkbenchDrawers>;

export interface WorkbenchDrawersProps {
  drawers: DrawersApi;
  pending: PendingApprovals & { refresh(): void };
  conversationId: number | null;
  focusRun(runId: number | null): void;
  openConversation(id: number | null): void;
  announce(text: string): void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  setHighlightRunId(id: number | null): void;
}

/** 待审批定位：关抽屉 → 切会话 → 焦点到运行卡片并居中（地址带 run）。 */
function locateProposal(
  item: PendingApprovals['proposals'][number],
  deps: {
    conversationId: number | null;
    focusRun(runId: number | null): void;
    openConversation(id: number | null): void;
    announce(text: string): void;
    setHighlightRunId(id: number | null): void;
    close(): void;
  },
): void {
  deps.close();
  deps.setHighlightRunId(item.runId);
  if (item.conversationId !== null && item.conversationId !== deps.conversationId) {
    deps.openConversation(item.conversationId);
  }
  if (item.runId !== null) {
    deps.focusRun(item.runId);
    deps.announce(`定位到运行 #${item.runId} 的提案 ${item.number}`);
    const node = document.querySelector(`[data-run-id="${item.runId}"]`) as HTMLElement | null;
    node?.scrollIntoView({ block: 'center' });
    node?.focus();
  }
}

export function WorkbenchDrawers({
  drawers,
  pending,
  conversationId,
  focusRun,
  openConversation,
  announce,
  inputRef,
  setHighlightRunId,
}: WorkbenchDrawersProps): React.ReactElement {
  return (
    <>
      <SideDrawer
        open={drawers.railOpen}
        onOpenChange={drawers.setRailOpen}
        title="工作台"
        returnFocusRef={drawers.railButtonRef}
      >
        <WorkbenchRail variant="drawer-content" />
      </SideDrawer>
      <HistoryDrawer
        open={drawers.historyOpen}
        onOpenChange={drawers.setHistoryOpen}
        returnFocusRef={drawers.historyButtonRef}
        currentId={conversationId}
        onSelect={(id) => {
          drawers.setHistoryOpen(false);
          openConversation(id);
          announce(`打开对话「${id}」`);
        }}
        onDelete={(id) => {
          void aiWorkbenchApi.conversationDelete(id).then(() => {
            if (conversationId === id) openConversation(null);
            pending.refresh();
            announce('对话删除');
            inputRef.current?.focus();
          });
        }}
      />
      <ApprovalsDrawer
        open={drawers.approvalsOpen}
        onOpenChange={drawers.setApprovalsOpen}
        returnFocusRef={drawers.approvalsButtonRef}
        pending={pending}
        onLocate={(item) =>
          locateProposal(item, {
            conversationId,
            focusRun,
            openConversation,
            announce,
            setHighlightRunId,
            close: () => drawers.setApprovalsOpen(false),
          })
        }
      />
    </>
  );
}
