/**
 * 触发器详情 / 运行视图抽屉挂载与预填桥（批次 3，02-ui §6–§8）：从 workbench-page-view
 * 拆出守函数行数上限。预填经 CustomEvent 转发到页面 composer（不自动发送，T-F-07）。
 */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import { settingsApi } from '@/lib/api/settings';
import { TriggerDetailDrawer } from './trigger-detail-drawer';
import { RunViewDrawer } from './run-view-drawer';
import { focusComposerInput } from './use-trigger-views';
import type { useProposalActions } from './use-proposal-actions';

/** 总开关状态（右栏提示与抽屉提示共用同一查询；读取失败 null 不显示提示）。 */
export function useSchedulerEnabledState(): boolean | null {
  const query = useQuery({
    queryKey: queryKeys.settings,
    queryFn: ({ signal }) => settingsApi.settings(signal),
    staleTime: 30_000,
  });
  const raw = (query.data?.data.settings as Record<string, unknown> | undefined)
    ?.aiTriggerSchedulerEnabled;
  return typeof raw === 'boolean' ? raw : null;
}

/** 预填 → 页面 composer（经 CustomEvent；页面侧 useTriggerPrefillBridge 消费）。 */
export function prefillToComposer(request: {
  prefix: string;
  reference: { type: string; id: string; label: string } | null;
}): void {
  window.dispatchEvent(new CustomEvent('subdeck:workbench-prefill', { detail: request }));
}

export interface WorkbenchTriggerDrawersProps {
  triggers: {
    detailId: number | null;
    openDetail(trigger: unknown, entry?: HTMLElement | null): void;
    closeDetail(): void;
    runViewId: number | null;
    openRun(runId: number): void;
    closeRun(): void;
    detailEntryRef: React.RefObject<HTMLElement | null>;
  };
  schedulerState: boolean | null;
  /** M-7（N1 闭环）：运行视图待审批提案的审批按钮矩阵（页面级共享实例）。 */
  actions: ReturnType<typeof useProposalActions>;
  composer: {
    prefill(request: {
      prefix: string;
      reference: { type: string; id: string; label: string } | null;
    }): void;
  };
  announcer: { announce(text: string): void };
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  /** Phase 3 批 3（S1）：关闭全部工作台抽屉层（触发器「在对话中修改」同址修复）。 */
  closeAll(): void;
}

export function WorkbenchTriggerDrawers({
  triggers,
  schedulerState,
  actions,
  composer,
  announcer,
  inputRef,
  closeAll,
}: WorkbenchTriggerDrawersProps): React.ReactElement {
  return (
    <>
      <TriggerDetailDrawer
        triggerId={triggers.detailId}
        open={triggers.detailId !== null}
        onOpenChange={(open) => {
          if (!open) triggers.closeDetail();
        }}
        returnFocusRef={triggers.detailEntryRef}
        schedulerEnabled={schedulerState}
        onEditInChat={(item) => {
          // S1：先关全部工作台抽屉层（含 <1200 工作台抽屉）再预填 + 聚焦。
          closeAll();
          composer.prefill({
            prefix: `修改触发器「${item.name}」：`,
            reference: { type: 'trigger', id: String(item.id), label: `触发器「${item.name}」` },
          });
          announcer.announce(`修改触发器「${item.name}」：发送后生成提案`);
          focusComposerInput(inputRef);
        }}
        onOpenRun={(runId) => triggers.openRun(runId)}
      />
      <RunViewDrawer
        runId={triggers.runViewId}
        open={triggers.runViewId !== null}
        onOpenChange={(open) => {
          if (!open) triggers.closeRun();
        }}
        schedulerEnabled={schedulerState}
        actions={actions}
        onViewTrigger={(triggerId) => {
          if (triggerId === null) return;
          triggers.closeRun();
          triggers.openDetail(triggerId);
        }}
        onRetryRun={() => undefined}
        announce={announcer.announce}
      />
    </>
  );
}
