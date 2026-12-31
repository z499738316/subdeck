/**
 * <720 页头工具条（批次 4 收尾拆分；Phase 4 批 5 加导出）：
 * 历史 · 导出 · 工作台 · 新建对话（role=toolbar，44px 触达高度，px-2 等分）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { ConversationExportButton } from './conversation-export';
import type { WorkbenchHeaderProps } from './header-actions';

export function HeaderToolbar(props: WorkbenchHeaderProps): React.ReactElement {
  const { isNewConversation, conversationId, messages, messagesLoading } = props;
  const { onOpenHistory, onOpenRail, onNewConversation } = props;
  return (
    <div
      role="toolbar"
      aria-label="工作台操作"
      className="mb-2 flex gap-2 max-[719px]:flex"
      data-testid="workbench-toolbar"
    >
      <Button
        variant="secondary"
        onClick={onOpenHistory}
        className="hidden h-[44px] flex-1 px-2 max-[719px]:flex"
      >
        历史
      </Button>
      <ConversationExportButton
        conversationId={conversationId}
        messages={messages}
        messagesLoading={messagesLoading}
        className="hidden h-[44px] flex-1 px-2 max-[719px]:flex"
      />
      <Button
        variant="secondary"
        onClick={onOpenRail}
        className="hidden h-[44px] flex-1 px-2 max-[719px]:flex"
      >
        工作台
      </Button>
      <Button
        onClick={onNewConversation}
        aria-disabled={isNewConversation}
        className="hidden h-[44px] flex-1 px-2 max-[719px]:flex"
      >
        新建对话
      </Button>
    </div>
  );
}
