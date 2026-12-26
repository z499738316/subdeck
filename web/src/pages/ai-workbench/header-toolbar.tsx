/**
 * <720 页头工具条（批次 4 收尾拆分，02-ui §6.1）：历史、工作台、新建对话
 * （role=toolbar，44px 触达高度）。拆分自 workbench-header.tsx（只挪结构）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import type { WorkbenchHeaderProps } from './header-actions';

export function HeaderToolbar(props: WorkbenchHeaderProps): React.ReactElement {
  const { isNewConversation, onOpenHistory, onOpenRail, onNewConversation } = props;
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
        className="hidden h-[44px] flex-1 max-[719px]:flex"
      >
        历史
      </Button>
      <Button
        variant="secondary"
        onClick={onOpenRail}
        className="hidden h-[44px] flex-1 max-[719px]:flex"
      >
        工作台
      </Button>
      <Button
        onClick={onNewConversation}
        aria-disabled={isNewConversation}
        className="hidden h-[44px] flex-1 max-[719px]:flex"
      >
        新建对话
      </Button>
    </div>
  );
}
