/*
 * 有序密钥列表的纯派生/文案（P1a 1a）：排序、最后启用保护、状态标签、时间标签、上移/下移 id 序列。
 * 不写表单、不发请求；请求由 use-upstream-key-mutations 负责。
 */
import type { StatusChipTone } from '@/components/common/status-chip';
import { formatRelative } from '@/lib/format';
import { formModelRows } from '../ai-model/form-models';
import type { AiModelFormValues } from '../ai-model/schema';
import type { UpstreamKeyItem, UpstreamKeyTestResult } from '../ai-model/types';

export const KEY_LIST_HINT = '按列表顺序使用，第一个启用的密钥优先。失败只进入冷却，不会自动禁用。';
export const KEY_LIST_COOLDOWN_HINT =
  '冷却时长：401/403 5 分钟，429 30 秒，5xx 与网络错误 15 秒；冷却结束自动恢复。';
export const KEY_LIST_FOOTER = '密钥修改即时生效。';
export const AUTH_NONE_NOTICE = '当前不发送密钥；切换为「自动鉴权」后可管理。';
export const LAST_ENABLED_REASON =
  '至少保留 1 个启用的密钥；可在「鉴权方式」选择「上游不需要鉴权」。';
export const ORDER_SAVED = '密钥顺序已更新';
export const ORDER_FAILED = '密钥顺序保存失败，已恢复原顺序';
export const KEY_LAST_ENABLED_ID = 'key-last-enabled-reason';

/** 单密钥测试支持的类型（视频不支持连接测试，01 §3.4.4）。 */
export const KEY_TESTABLE_MODEL_TYPES = [
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'moderation',
] as const;

const TESTABLE_MODEL_TYPES = new Set<string>(KEY_TESTABLE_MODEL_TYPES);

export function isTestableModelType(type: string): boolean {
  return TESTABLE_MODEL_TYPES.has(type);
}

/** 资源当前表单里是否有启用且可测的模型行；没有则整列不显示「测试」。 */
export function hasTestableModelRow(values: AiModelFormValues): boolean {
  return formModelRows(values).some(
    (row) => row.enabled && TESTABLE_MODEL_TYPES.has(row.effectiveType),
  );
}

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

/** 冷却截止时刻；缺失/非法返回 null（回退到 cooling 标记，不显示假的剩余时间）。 */
export function cooldownDeadline(item: UpstreamKeyItem): number | null {
  const raw = String(item.cooldownUntil ?? '').trim();
  if (!raw) return null;
  const deadline = Date.parse(raw);
  return Number.isFinite(deadline) ? deadline : null;
}

export function cooldownRemainingMs(item: UpstreamKeyItem, now = Date.now()): number | null {
  const deadline = cooldownDeadline(item);
  return deadline === null ? null : deadline - now;
}

/** 冷却中 = cooling 且（无截止时间或截止时间未到）；到 0 立即视为已恢复。 */
export function isKeyCooling(item: UpstreamKeyItem, now = Date.now()): boolean {
  if (!item.cooling) return false;
  const deadline = cooldownDeadline(item);
  return deadline === null || deadline > now;
}

/** 冷却剩余文案：≥60 秒按分钟向上取整，<60 秒按秒向上取整。 */
export function formatCooldownRemaining(remainingMs: number): string {
  const seconds = Math.max(0, remainingMs) / 1000;
  if (seconds < 60) return `冷却 · 剩 ${Math.ceil(seconds)} 秒`;
  return `冷却 · 剩 ${Math.ceil(seconds / 60)} 分钟`;
}

export interface KeyStatusView {
  tone: StatusChipTone;
  label: string;
}

/** 状态标签优先级：停用 > 冷却（+剩余时间）> 启用；冷却用 cooldownUntil 派生。 */
export function keyStatusView(item: UpstreamKeyItem, now = Date.now()): KeyStatusView {
  if (!item.enabled) return { tone: 'neutral', label: '停用' };
  if (item.cooling) {
    const deadline = cooldownDeadline(item);
    if (deadline === null) return { tone: 'warn', label: '冷却' };
    if (deadline > now) return { tone: 'warn', label: formatCooldownRemaining(deadline - now) };
  }
  return { tone: 'success', label: '启用' };
}

/** 行中元信息：最近使用 / 未使用 / 失败次数；冷却状态与剩余时间只由状态标签表达。 */
export function keyMetaLabels(item: UpstreamKeyItem): string[] {
  const labels: string[] = [];
  if (item.lastUsedAt) labels.push(`最近使用 ${formatRelative(item.lastUsedAt)}`);
  else if (item.failureCount === 0) labels.push('未使用');
  if (item.failureCount > 0) labels.push(`失败 ${item.failureCount} 次`);
  return labels;
}

/** 测试结果文案：只含状态码/固定原因，不含密钥、上游地址或响应体。 */
export function keyTestResultLabel(result: UpstreamKeyTestResult): string {
  if (result.ok) return `通过 · ${Math.max(0, Math.round(result.latencyMs))} ms`;
  if (result.status > 0) return `失败 · ${result.status}`;
  if (result.errorKind === 'timeout') return '失败 · 超时';
  if (result.errorKind === 'network') return '失败 · 网络错误';
  return '失败 · 响应异常';
}

export type KeyTestRowState =
  { phase: 'pending' } | { phase: 'passed'; text: string } | { phase: 'failed'; text: string };

export function keyTestRowState(result: UpstreamKeyTestResult): KeyTestRowState {
  return result.ok
    ? { phase: 'passed', text: keyTestResultLabel(result) }
    : { phase: 'failed', text: keyTestResultLabel(result) };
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
