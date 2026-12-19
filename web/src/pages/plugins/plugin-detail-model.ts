/** 详情/时长/文案辅助（纯函数，单测覆盖）。 */
import { formatDuration } from '@/lib/format';

export function formatDetailDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  return formatDuration(ms);
}

export function pluginPagePath(id: string): string {
  return `/plugins/${encodeURIComponent(id)}`;
}

export function pluginPathMatches(pathname: string, id: string): boolean {
  return pathname === `/plugins/${id}` || pathname === pluginPagePath(id);
}
