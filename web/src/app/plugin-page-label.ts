/*
 * 插件内容页顶栏标签（02-ui §2.7）：面包屑末级、移动顶栏页名与窗口标题三处同源。
 * 仅当 pathname 匹配 /plugins/:id 时读插件详情缓存（与插件内容页共用同一次请求，
 * queryKeys.extensionsPlugin(id)），其余路由返回 undefined 且不发请求；
 * 数据到达前返回 undefined，展示层回退现状文案「插件」。
 */
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

const PLUGIN_PAGE_PATTERN = /^\/plugins\/([^/]+)$/;

export function usePluginPageLabel(pathname: string): string | undefined {
  const match = PLUGIN_PAGE_PATTERN.exec(pathname);
  const pluginId = match ? decodeURIComponent(match[1]) : '';
  const query = useQuery({
    queryKey: queryKeys.extensionsPlugin(pluginId),
    queryFn: ({ signal }) => api.extensionPlugin(pluginId, signal),
    enabled: Boolean(pluginId),
    retry: false,
    staleTime: 15_000,
  });
  const detail = query.data?.data;
  if (!pluginId || !detail) return undefined;
  return detail.displayName || detail.name;
}
