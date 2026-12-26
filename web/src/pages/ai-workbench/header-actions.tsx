/**
 * 页头按钮区（批次 4 收尾拆分，02-ui §6.1）：待审批 N（只增播报由计数 hook 负责）、
 * 历史对话、<1200 的「工作台」按钮、＋ 新建对话（桌面）。
 * 拆分自 workbench-header.tsx（只挪结构，不改文案与 testid）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';

export interface WorkbenchHeaderProps {
  pendingCount: number | null;
  pendingFailed: boolean;
  isNewConversation: boolean;
  onOpenApprovals(): void;
  approvalsButtonRef?: React.RefObject<HTMLButtonElement | null>;
  onOpenHistory(): void;
  historyButtonRef?: React.RefObject<HTMLButtonElement | null>;
  onOpenRail(): void;
  railButtonRef?: React.RefObject<HTMLButtonElement | null>;
  onNewConversation(): void;
  newButtonRef?: React.RefObject<HTMLButtonElement | null>;
}

/** <1200 视口（原 workbench-header 内联 narrow 状态）。 */
function useNarrowViewport(): boolean {
  const [narrow, setNarrow] = React.useState(() => window.innerWidth < 1200);
  React.useEffect(() => {
    const media = window.matchMedia('(max-width: 1199px)');
    const listener = (): void => setNarrow(media.matches);
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, []);
  return narrow;
}

export function HeaderActions(props: WorkbenchHeaderProps): React.ReactElement {
  const {
    pendingCount,
    pendingFailed,
    isNewConversation,
    onOpenApprovals,
    approvalsButtonRef,
    onOpenHistory,
    historyButtonRef,
    onOpenRail,
    railButtonRef,
    onNewConversation,
    newButtonRef,
  } = props;
  const narrow = useNarrowViewport();
  const approvalsLabel =
    pendingCount === null ? (pendingFailed ? '待审批' : '待审批…') : `待审批 ${pendingCount}`;
  return (
    <>
      <Button
        ref={approvalsButtonRef}
        variant="secondary"
        onClick={onOpenApprovals}
        aria-label={pendingCount === null ? '待审批' : `待审批 ${pendingCount} 项`}
        aria-busy={pendingCount === null && !pendingFailed}
        data-testid="open-approvals"
      >
        {approvalsLabel}
      </Button>
      <Button
        variant="secondary"
        onClick={onOpenHistory}
        ref={historyButtonRef}
        data-testid="open-history"
      >
        <span className="max-md:hidden">历史对话</span>
        <span className="md:hidden">历史</span>
      </Button>
      {narrow ? (
        <Button
          variant="secondary"
          onClick={onOpenRail}
          ref={railButtonRef}
          data-testid="open-rail"
        >
          工作台
        </Button>
      ) : null}
      <Button
        ref={newButtonRef}
        onClick={onNewConversation}
        aria-disabled={isNewConversation}
        className="max-md:hidden"
        data-testid="new-conversation"
      >
        ＋ 新建对话
      </Button>
    </>
  );
}
