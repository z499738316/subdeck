/**
 * 页头按钮区（批次 4 收尾拆分，02-ui §6.1）：待审批 N（只增播报由计数 hook 负责）、
 * 历史对话、<1200 的「工作台」按钮、＋ 新建对话（桌面）。
 * 拆分自 workbench-header.tsx（只挪结构，不改文案与 testid）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import type { AiWorkbenchMessageView } from '@/lib/contracts/generated';
import { ConversationExportButton } from './conversation-export';

export interface WorkbenchHeaderProps {
  pendingCount: number | null;
  pendingFailed: boolean;
  isNewConversation: boolean;
  conversationId: number | null;
  messages: AiWorkbenchMessageView[];
  messagesLoading: boolean;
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

function HistoryExportButtons(props: WorkbenchHeaderProps): React.ReactElement {
  return (
    <>
      <Button
        variant="secondary"
        onClick={props.onOpenHistory}
        ref={props.historyButtonRef}
        data-testid="open-history"
      >
        <span className="max-md:hidden">历史对话</span>
        <span className="md:hidden">历史</span>
      </Button>
      <ConversationExportButton
        conversationId={props.conversationId}
        messages={props.messages}
        messagesLoading={props.messagesLoading}
        className="max-md:hidden"
      />
    </>
  );
}

export function HeaderActions(props: WorkbenchHeaderProps): React.ReactElement {
  const narrow = useNarrowViewport();
  const approvalsLabel =
    props.pendingCount === null
      ? props.pendingFailed
        ? '待审批'
        : '待审批…'
      : `待审批 ${props.pendingCount}`;
  return (
    <>
      <Button
        ref={props.approvalsButtonRef}
        variant="secondary"
        onClick={props.onOpenApprovals}
        aria-label={props.pendingCount === null ? '待审批' : `待审批 ${props.pendingCount} 项`}
        aria-busy={props.pendingCount === null && !props.pendingFailed}
        data-testid="open-approvals"
      >
        {approvalsLabel}
      </Button>
      <HistoryExportButtons {...props} />
      {narrow ? (
        <Button
          variant="secondary"
          onClick={props.onOpenRail}
          ref={props.railButtonRef}
          data-testid="open-rail"
        >
          工作台
        </Button>
      ) : null}
      <Button
        ref={props.newButtonRef}
        onClick={props.onNewConversation}
        aria-disabled={props.isNewConversation}
        className="max-md:hidden"
        data-testid="new-conversation"
      >
        ＋ 新建对话
      </Button>
    </>
  );
}
