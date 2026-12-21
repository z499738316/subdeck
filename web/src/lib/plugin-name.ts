/*
 * 插件显示名取值单一事实来源（02-ui §2.1）：所有展示位统一引用，
 * 禁止在组件里散写 `displayName || name`。
 * - pluginTitle：卡片标题、操作 aria-label、各对话框标题、内容页 h1/iframe title、
 *   面包屑末级、移动顶栏页名、窗口标题、卸载确认名。
 * - pluginMenuLabel：侧栏菜单项文字与排序键、卡片「菜单」事实格、详情「菜单」行
 *   （侧栏默认名比其余位置多一级 menu.label 兜底，与 4.26.2 前行为一致）。
 * 显示名仅作展示：不参与路由 / id / 权限匹配（路由仍用插件 id）。
 */
import type { PluginHostSummary } from '@/lib/contracts/generated';

export function pluginTitle(item: PluginHostSummary): string {
  return item.displayName || item.name;
}

export function pluginMenuLabel(item: PluginHostSummary): string {
  return item.displayName || item.menu?.label || item.name;
}
