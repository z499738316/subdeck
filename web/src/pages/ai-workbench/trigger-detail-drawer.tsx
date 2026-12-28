/**
 * 触发器详情抽屉（批次 3，02-ui §6）：只读八项定义列表（纯文本渲染，T-F-01：
 * 零原生 HTML 注入面 / safe-markdown）+ 提示词 200 码点截断可展开 + 最近运行 10 行 +
 * 底部「在对话中修改」；抽屉内零写入口（S1 口径：停止与审批在运行视图）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { SideDrawer } from '@/components/common/side-drawer';
import { StatusChip } from '@/components/common/status-chip';
import { useTriggerDetail, useTriggerRecentRuns, type TriggerListItem } from './use-triggers';
import { TriggerDetailBody } from './trigger-detail-body';

export interface TriggerDetailDrawerProps {
  /** 目标触发器（列表行传入）；id-only 深链时仅编号。 */
  triggerId: number | null;
  open: boolean;
  onOpenChange(open: boolean): void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  schedulerEnabled: boolean | null;
  onEditInChat(item: TriggerListItem): void;
  onOpenRun(runId: number): void;
}

export function TriggerDetailDrawer({
  triggerId,
  open,
  onOpenChange,
  returnFocusRef,
  schedulerEnabled,
  onEditInChat,
  onOpenRun,
}: TriggerDetailDrawerProps): React.ReactElement {
  const { data, isLoading, isMissing, isError, refetch } = useTriggerDetail(
    open ? triggerId : null,
  );
  const runs = useTriggerRecentRuns(open && data ? triggerId : null);

  const statusWord = data?.enabled ? '启用' : '停用';
  return (
    <SideDrawer
      open={open}
      onOpenChange={onOpenChange}
      width="medium"
      returnFocusRef={returnFocusRef}
      title={data ? `触发器「${data.name}」` : '触发器'}
      titleAddon={
        data ? (
          <StatusChip tone={data.enabled ? 'success' : 'neutral'}>{statusWord}</StatusChip>
        ) : null
      }
      footer={
        data && !isMissing ? (
          <div>
            <p className="mb-2 text-hint text-dim">详情只读；修改请在对话中描述</p>
            <Button
              className="w-full max-[899px]:h-11"
              data-testid="trigger-edit-in-chat"
              onClick={() => data && onEditInChat(data)}
            >
              在对话中修改
            </Button>
          </div>
        ) : null
      }
    >
      <TriggerDetailBody
        data={data}
        isLoading={isLoading}
        isMissing={isMissing}
        isError={isError}
        schedulerEnabled={schedulerEnabled}
        onRetry={() => refetch()}
        runIds={runs.runIds}
        runsLoading={runs.isLoading}
        runsError={runs.isError}
        onRetryRuns={() => runs.refetch()}
        onOpenRun={onOpenRun}
      />
    </SideDrawer>
  );
}
