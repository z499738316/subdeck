/**
 * 产出详情抽屉（Phase 3 批 3，02-ui §4.2）：只读；标题按类型 + 状态芯片；底部固定区
 * 「在对话中修改」只预填；零写入口；<1200 叠在工作台抽屉之上（as-built 同构）；
 * 不存在 / 加载 / 失败分流；深链进入时数据到达后播报一次。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { SideDrawer } from '@/components/common/side-drawer';
import { StatusChip } from '@/components/common/status-chip';
import { EmptyState } from '@/components/common/empty-state';
import { InlineError } from '@/components/common/inline-error';
import { outputTypeTitle } from './workbench-model';
import { OutputDetailFields } from './output-detail-fields';
import { OutputContentSection } from './output-content-section';
import { OutputReadings } from './output-readings';
import { useOutputDetail, type OutputDetail } from './use-outputs';

export interface OutputDetailDrawerProps {
  outputId: number | null;
  open: boolean;
  onOpenChange(open: boolean): void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  schedulerEnabled: boolean | null;
  /** 深链进入：数据到达后播报「打开{类型}「{名称}」」一次；不存在播报警告。 */
  deepLink: boolean;
  onEditInChat(item: OutputDetail): void;
  onAdoptDraft?(item: OutputDetail): void;
  initialTab?: 'body' | 'draft';
  announce(text: string, urgent?: boolean): void;
}

function DetailSkeleton(): React.ReactElement {
  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="output-detail-skeleton"
      className="space-y-3 pt-2"
    >
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className="space-y-1.5">
          <div className="sd-skeleton h-4 w-24" />
          <div className="sd-skeleton h-5 w-full" />
        </div>
      ))}
      <div className="sd-skeleton h-40 w-full" />
    </div>
  );
}

/** 深链播报：每次深链进入只播一次（关闭后重置；重取 / 刷新不重播）。 */
function useDeepLinkAnnounce(
  open: boolean,
  deepLink: boolean,
  data: OutputDetail | undefined,
  isMissing: boolean,
  announce: (text: string, urgent?: boolean) => void,
): void {
  const openedRef = React.useRef(false);
  const missingRef = React.useRef(false);
  React.useEffect(() => {
    if (!open) {
      openedRef.current = false;
      missingRef.current = false;
    }
  }, [open]);
  React.useEffect(() => {
    if (!open || !deepLink || !data || openedRef.current) return;
    openedRef.current = true;
    announce(`打开${outputTypeTitle(data.type)}「${data.title}」`);
  }, [announce, data, deepLink, open]);
  React.useEffect(() => {
    if (!open || !deepLink || !isMissing || missingRef.current) return;
    missingRef.current = true;
    announce('产出不存在', true);
  }, [announce, deepLink, isMissing, open]);
}

function DrawerBody({
  data,
  isLoading,
  isMissing,
  isError,
  onRetry,
  schedulerEnabled,
  initialTab,
  onAdoptDraft,
}: {
  data: OutputDetail | undefined;
  isLoading: boolean;
  isMissing: boolean;
  isError: boolean;
  onRetry(): void;
  schedulerEnabled: boolean | null;
  initialTab?: 'body' | 'draft';
  onAdoptDraft?(item: OutputDetail): void;
}): React.ReactElement {
  if (isMissing) {
    return (
      <EmptyState compact title="产出不存在" description="可能已被删除" testId="output-not-found" />
    );
  }
  if (isLoading || !data) {
    return isError ? (
      <InlineError message="产出读取失败" onRetry={onRetry} testId="output-detail-error" />
    ) : (
      <DetailSkeleton />
    );
  }
  return (
    <div className="space-y-5">
      <OutputDetailFields detail={data} />
      {data.type === 'widget' ? (
        <OutputReadings outputId={data.id} enabled={data.enabled} definition={data.definition} />
      ) : (
        <OutputContentSection
          key={`${data.id}-${initialTab ?? 'body'}`}
          detail={data}
          schedulerEnabled={schedulerEnabled}
          initialTab={initialTab}
          onAdoptDraft={onAdoptDraft}
        />
      )}
    </div>
  );
}

export function OutputDetailDrawer({
  outputId,
  open,
  onOpenChange,
  returnFocusRef,
  schedulerEnabled,
  deepLink,
  onEditInChat,
  onAdoptDraft,
  initialTab,
  announce,
}: OutputDetailDrawerProps): React.ReactElement {
  const { data, isLoading, isMissing, isError, refetch } = useOutputDetail(open ? outputId : null);
  useDeepLinkAnnounce(open, deepLink, data, isMissing, announce);
  const showFooter = data !== undefined && !isMissing;
  return (
    <SideDrawer
      open={open}
      onOpenChange={onOpenChange}
      width="medium"
      returnFocusRef={returnFocusRef}
      focusTitleOnOpen
      title={data ? `${outputTypeTitle(data.type)}「${data.title}」` : '产出'}
      titleAddon={
        data && !isMissing ? (
          <StatusChip tone={data.enabled ? 'success' : 'neutral'}>
            {data.enabled ? '启用' : '停用'}
          </StatusChip>
        ) : null
      }
      footer={
        showFooter ? (
          <div>
            <p className="mb-2 text-hint text-dim">详情只读；修改请在对话中描述</p>
            <Button
              className="w-full max-[899px]:h-11"
              data-testid="output-edit-in-chat"
              onClick={() => data && onEditInChat(data)}
            >
              在对话中修改
            </Button>
          </div>
        ) : null
      }
    >
      <DrawerBody
        data={data}
        isLoading={isLoading}
        isMissing={isMissing}
        isError={isError}
        onRetry={() => refetch()}
        schedulerEnabled={schedulerEnabled}
        initialTab={initialTab}
        onAdoptDraft={onAdoptDraft}
      />
    </SideDrawer>
  );
}
