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
  /** 批次 3：触发器段回调透传（抽屉内工作台栏 → 详情抽屉 / 预填）。 */
  onOpenDetail(trigger: unknown, entry?: HTMLElement | null): void;
  onPrefill(request: unknown): void;
  /** Phase 3 批 3：产出段回调透传（抽屉内工作台栏 → 产出详情 / 预填）。 */
  onOpenOutput(output: unknown, entry?: HTMLElement | null): void;
  onOutputPrefill(request: unknown): void;
  /** M-7（N1 闭环）：trigger 来源运行没有会话时间线——定位改走运行视图抽屉。 */
  onLocateTriggerRun(runId: number): void;
  /** M-7：判定运行行是否 trigger 来源（页面层查详情缓存）。 */
  isTriggerRun(runId: number): boolean;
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
    onLocateTriggerRun(runId: number): void;
    isTriggerRun(runId: number): boolean;
  },
): void {
  deps.close();
  // M-7 终审修复：trigger 来源运行不在会话时间线——直接开运行视图（N1 闭环，
  // 与 01 §AC-06-2「诊断链接切到该运行」一致）；会话来源运行照旧 focusRun。
  if (item.runId !== null && deps.isTriggerRun(item.runId)) {
    deps.onLocateTriggerRun(item.runId);
    deps.announce(`定位到运行 #${item.runId} 的提案 ${item.number}`);
    return;
  }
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

/** 历史对话抽屉（规模拆分）：选择 / 删除回调。 */
function HistoryDrawerSection({
  drawers,
  pending,
  conversationId,
  openConversation,
  announce,
  inputRef,
}: Pick<
  WorkbenchDrawersProps,
  'drawers' | 'pending' | 'conversationId' | 'openConversation' | 'announce' | 'inputRef'
>): React.ReactElement {
  return (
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
  );
}

/** 工作台栏抽屉（<1200 的内容抽屉：触发器段 + 产出段）。 */
function RailDrawer({
  drawers,
  onOpenDetail,
  onPrefill,
  onOpenOutput,
  onOutputPrefill,
}: Pick<
  WorkbenchDrawersProps,
  'drawers' | 'onOpenDetail' | 'onPrefill' | 'onOpenOutput' | 'onOutputPrefill'
>): React.ReactElement {
  return (
    <SideDrawer
      open={drawers.railOpen}
      onOpenChange={drawers.setRailOpen}
      title="工作台"
      returnFocusRef={drawers.railButtonRef}
    >
      <WorkbenchRail
        variant="drawer-content"
        onOpenDetail={onOpenDetail}
        onPrefill={onPrefill}
        onOpenOutput={onOpenOutput}
        onOutputPrefill={onOutputPrefill}
      />
    </SideDrawer>
  );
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
  onOpenDetail,
  onPrefill,
  onOpenOutput,
  onOutputPrefill,
  onLocateTriggerRun,
  isTriggerRun,
}: WorkbenchDrawersProps): React.ReactElement {
  return (
    <>
      <RailDrawer
        drawers={drawers}
        onOpenDetail={onOpenDetail}
        onPrefill={onPrefill}
        onOpenOutput={onOpenOutput}
        onOutputPrefill={onOutputPrefill}
      />
      <HistoryDrawerSection
        drawers={drawers}
        pending={pending}
        conversationId={conversationId}
        openConversation={openConversation}
        announce={announce}
        inputRef={inputRef}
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
            onLocateTriggerRun,
            isTriggerRun,
          })
        }
      />
    </>
  );
}
