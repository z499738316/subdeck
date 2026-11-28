import { useSyncExternalStore } from 'react';

/** 会话内壳状态：侧栏开合 + 顶部会话标签；刷新即重建，不写 localStorage。 */
export type SidebarMode = 'expanded' | 'rail';

export interface ShellTab {
  /** 路由键：/stats 归并到 /logs；聚合列表/MCP 详情/整包编辑器归并到 /aggregates。 */
  key: string;
  /** 标签标题：页面短名，不含 query/token。 */
  title: string;
  /** 切回该标签时的 URL：当前 pathname + search（聚合归并标签保留详情地址）。 */
  url: string;
}

interface ShellSnapshot {
  sidebar: SidebarMode;
  tabs: ShellTab[];
  activeKey: string | null;
}

export const MAX_SHELL_TABS = 8;

let sidebar: SidebarMode = 'expanded';
let tabs: ShellTab[] = [];
let activeKey: string | null = null;
/** 最近使用顺序：末尾最新；标签条最多 8 个。 */
let used: string[] = [];
let snapshot: ShellSnapshot = { sidebar, tabs, activeKey };
const listeners = new Set<() => void>();

function publish(): void {
  snapshot = { sidebar, tabs: tabs.map((tab) => ({ ...tab })), activeKey };
  for (const listener of listeners) listener();
}

export function subscribeShell(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getShellSnapshot(): ShellSnapshot {
  return snapshot;
}

export function useShellStore(): ShellSnapshot {
  return useSyncExternalStore(subscribeShell, getShellSnapshot, getShellSnapshot);
}

export function setSidebar(mode: SidebarMode): void {
  if (sidebar === mode) return;
  sidebar = mode;
  publish();
}

export function toggleSidebar(): void {
  setSidebar(sidebar === 'expanded' ? 'rail' : 'expanded');
}

const AGGREGATE_TAB_KEY = '/aggregates';

function normalizePathname(pathname: string): string {
  if (pathname.length <= 1) return pathname;
  return pathname.replace(/\/+$/, '') || '/';
}

/** 会话标签路由键：/stats 归并 /logs；聚合列表、MCP 详情与整包编辑器共用一个“聚合”标签。 */
export function routeTabKey(pathname: string): string {
  const path = normalizePathname(pathname);
  if (path === '/stats') return '/logs';
  if (path === AGGREGATE_TAB_KEY || path.startsWith(`${AGGREGATE_TAB_KEY}/`)) {
    return AGGREGATE_TAB_KEY;
  }
  if (path.startsWith('/profile/')) return AGGREGATE_TAB_KEY;
  return path;
}

/** 归并标签切回时使用当前详情地址（而不是归并键）；/stats 等别名仍落到目标页。 */
function tabUrl(pathname: string, key: string, search: string): string {
  const path = key === AGGREGATE_TAB_KEY ? pathname : key;
  return `${path}${search}`;
}

function touch(key: string): void {
  used = used.filter((item) => item !== key);
  used.push(key);
}

function evictOne(): void {
  const victim = used.find((key) => key !== activeKey);
  if (victim === undefined) return;
  used = used.filter((key) => key !== victim);
  tabs = tabs.filter((tab) => tab.key !== victim);
}

/**
 * 路由变化时同步标签：同一路由键只更新 URL（筛选/Tab/分页参数不新开标签）；
 * 聚合子路由共用“聚合”标签并记录当前详情地址；超过 8 个时关闭最久未使用的非当前标签。
 */
export function syncShellTab(pathname: string, search: string, title: string): void {
  const key = routeTabKey(pathname);
  const url = tabUrl(pathname, key, search);
  const existing = tabs.find((tab) => tab.key === key);
  if (existing) {
    existing.title = title;
    existing.url = url;
  } else {
    if (tabs.length >= MAX_SHELL_TABS) evictOne();
    tabs = [...tabs, { key, title, url }];
  }
  activeKey = key;
  touch(key);
  publish();
}

/** 关闭标签；返回关闭后的建议落点（右邻 → 左邻 → 首页）。 */
export function closeShellTab(key: string): string {
  const index = tabs.findIndex((tab) => tab.key === key);
  if (index < 0) return '/';
  const fallback = tabs[index + 1]?.url ?? tabs[index - 1]?.url ?? '/';
  tabs = tabs.filter((tab) => tab.key !== key);
  used = used.filter((item) => item !== key);
  if (activeKey === key) activeKey = null;
  publish();
  return fallback;
}

/** 退出登录：清空标签，下一次路由进入时重建。 */
export function resetShellTabs(): void {
  tabs = [];
  used = [];
  activeKey = null;
  publish();
}
