export type NotifyResultTone = 'success' | 'danger' | 'warn' | 'neutral';

export interface NotifyResultMeta {
  label: string;
  tone: NotifyResultTone;
}

/**
 * 通知记录结果中文映射唯一入口（M9）：先 trim + toLowerCase；
 * 空值按跳过，未知值不向用户显示英文原值。旧 `success` 兼容为成功。
 */
export function notifyResultMeta(raw: unknown): NotifyResultMeta {
  const key = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (key === 'sent' || key === 'success') return { label: '成功', tone: 'success' };
  if (key === 'failed') return { label: '失败', tone: 'danger' };
  if (key === 'skipped' || key === '') return { label: '跳过', tone: 'warn' };
  return { label: '未知', tone: 'neutral' };
}

function finiteNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** 通知记录耗时：<1000ms 显示 `N ms`，≥1000ms 显示 `N.N s`，0/负/缺失/非有限显示 `—`。 */
export function formatNotifyDuration(ms: number | null | undefined): string {
  const value = finiteNumber(ms);
  if (value === null || value <= 0) return '—';
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(1)} s`;
}

/** 尝试次数：非负整数，缺失/非法按 0；展示为「尝试 N 次」。 */
export function formatNotifyAttempts(attempts: number | null | undefined): string {
  const value = finiteNumber(attempts);
  const count = value === null ? 0 : Math.max(0, Math.floor(value));
  return `尝试 ${count} 次`;
}

/** 结果列单条元信息：`耗时 {时长} · 尝试 {N} 次`。 */
export function formatNotifyOutcomeMeta(
  durationMs: number | null | undefined,
  attempts: number | null | undefined,
): string {
  return `耗时 ${formatNotifyDuration(durationMs)} · ${formatNotifyAttempts(attempts)}`;
}
