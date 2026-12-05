import type { QueryClient } from '@tanstack/react-query';
import type { MeResponse, SettingsResponse } from '@/lib/contracts/generated';
import { queryKeys } from '@/lib/query-keys';

/** 保存设置后用服务端响应更新缓存，避免全局页脚/表单读到旧值。 */
export function applySettingsResponse(queryClient: QueryClient, saved: SettingsResponse): void {
  queryClient.setQueryData(queryKeys.settings, saved);
}

/** 备案信息同时写回会话缓存，页脚在不刷新页面的情况下立即更新。 */
export function applyFilingToMe(
  queryClient: QueryClient,
  icpNumber: string,
  policeNumber: string,
): void {
  queryClient.setQueryData<MeResponse>(queryKeys.me, (previous) =>
    previous ? { ...previous, data: { ...previous.data, icpNumber, policeNumber } } : previous,
  );
}
