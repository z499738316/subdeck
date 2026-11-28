/*
 * 有序密钥列表的纯派生/文案（P1a 1a）：排序、最后启用保护、状态灯、时间标签、上移/下移 id 序列。
 * 不写表单、不发请求；请求由 use-upstream-key-mutations 负责。
 */
import type { LampStatus } from '@/components/common/status-lamp';
import { formatDateTime, formatRelative } from '@/lib/format';
import type { UpstreamKeyItem } from '../ai-model/types';

export const KEY_LIST_HINT = '按列表顺序使用，第一个启用的密钥优先。失败只进入冷却，不会自动禁用。';
export const KEY_LIST_FOOTER = '密钥修改即时生效。';
export const AUTH_NONE_NOTICE = '当前不发送密钥；切换为「自动鉴权」后可管理。';
export const LAST_ENABLED_REASON =
  '至少保留 1 个启用的密钥；可在「鉴权方式」选择「上游不需要鉴权」。';
export const ORDER_SAVED = '密钥顺序已更新';
export const ORDER_FAILED = '密钥顺序保存失败，已恢复原顺序';
export const KEY_LAST_ENABLED_ID = 'key-last-enabled-reason';

export function keyAddReason(canAdd: boolean, max: number): string | undefined {
  return canAdd ? undefined : `最多 ${max} 个密钥`;
}

function compareIds(a: number | string, b: number | string): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

/** 展示顺序 = `sort ASC, id ASC`。 */
export function sortKeys(items: UpstreamKeyItem[]): UpstreamKeyItem[] {
  return [...items].sort((a, b) => a.sort - b.sort || compareIds(a.id, b.id));
}

export function enabledKeyCount(items: UpstreamKeyItem[]): number {
  return items.filter((item) => item.enabled).length;
}

/** 乐观排序视图：按 ids 重排；未知 id 忽略，未列出的项按原顺序补末尾。 */
export function applyKeyOrder(
  items: UpstreamKeyItem[],
  ids: Array<number | string>,
): UpstreamKeyItem[] {
  const byId = new Map(items.map((item) => [String(item.id), item]));
  const listed = new Set(ids.map(String));
  const ordered: UpstreamKeyItem[] = [];
  for (const id of ids) {
    const item = byId.get(String(id));
    if (item) ordered.push(item);
  }
  for (const item of items) {
    if (!listed.has(String(item.id))) ordered.push(item);
  }
  return ordered;
}

/** 最后一个启用密钥：禁止禁用/删除。 */
export function isLastEnabledKey(items: UpstreamKeyItem[], item: UpstreamKeyItem): boolean {
  return item.enabled && enabledKeyCount(items) <= 1;
}

export interface KeyStatusView {
  status: LampStatus;
  label: '启用' | '已停用' | '冷却中';
}

export function keyStatusView(item: UpstreamKeyItem): KeyStatusView {
  if (item.cooling) return { status: 'warn', label: '冷却中' };
  if (item.enabled) return { status: 'ok', label: '启用' };
  return { status: 'idle', label: '已停用' };
}

/** 行中元信息：最近使用 / 失败次数 / 冷却至（含最后错误码）。 */
export function keyMetaLabels(item: UpstreamKeyItem): string[] {
  const labels = [item.lastUsedAt ? `最近使用 ${formatRelative(item.lastUsedAt)}` : '未使用'];
  if (item.failureCount > 0) labels.push(`失败 ${item.failureCount} 次`);
  if (item.cooling) {
    const code = item.lastErrorCode ? `（${item.lastErrorCode}）` : '';
    labels.push(
      item.cooldownUntil ? `冷却至 ${formatDateTime(item.cooldownUntil)}${code}` : `冷却中${code}`,
    );
  }
  return labels;
}

/** 上移/下移后的完整 id 序列；越界返回 null（首/末行按钮已禁用）。 */
export function movedKeyIds(
  items: UpstreamKeyItem[],
  index: number,
  direction: -1 | 1,
): Array<number | string> | null {
  const target = index + direction;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return null;
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next.map((item) => item.id);
}
