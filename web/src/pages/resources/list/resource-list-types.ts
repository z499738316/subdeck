import type { ReactNode } from 'react';

/** 服务端列表分页信息（Pagination 子集，供 ListPagination 使用）。 */
export interface ResourceListPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/** 「全部」列表里的 MCP 卡片段：与资源卡同栅格；count 进入工具栏结果数。 */
export interface ResourceListMcpSection {
  cards: ReactNode;
  /** 实际渲染的 MCP 卡数（内置 + 外部命中搜索）。 */
  count: number;
  /** 是否有外部 MCP 命中搜索（空态判定用）。 */
  hasExternal: boolean;
  /** 加载/失败提示（资源未加载完时不展示）。 */
  status?: ReactNode;
}
