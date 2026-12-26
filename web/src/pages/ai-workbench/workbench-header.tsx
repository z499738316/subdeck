/**
 * 页头操作行（批次 4，02-ui §6.1）：待审批 N（只增播报）、历史对话、＋ 新建对话；
 * <1200 加「工作台」按钮；<720 用工具条。按钮区与工具条拆分在 header-actions.tsx /
 * header-toolbar.tsx（批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import { PageHeader } from '@/components/common/page-header';
import { HeaderActions } from './header-actions';
import { HeaderToolbar } from './header-toolbar';
import type { WorkbenchHeaderProps } from './header-actions';

export function WorkbenchHeader(props: WorkbenchHeaderProps): React.ReactElement {
  return (
    <>
      <PageHeader
        title="AI 工作台"
        description="对话里排障、查询与配置；写操作确认后执行"
        actions={<HeaderActions {...props} />}
      />
      {/* <720 工具条：历史、工作台、新建对话（role=toolbar） */}
      <HeaderToolbar {...props} />
    </>
  );
}
