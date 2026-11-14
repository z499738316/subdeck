import type { McpCheckResponse, McpToolDiff } from '@/lib/api-types';

/*
 * 巡检结果 UI 模型（2.5.0）：只做归一化与中文类别映射，不猜后端未返回的 diff。
 * diff 只在 status=on 时展示；warn/bad 保留“未更新缓存/未计算删除”的语义。
 */

export interface CheckOutcome {
  key: string;
  name: string;
  status: string;
  toolCount: number;
  errorCode?: string;
  error?: string;
  diff?: McpToolDiff;
  recovered?: boolean;
  checkedAt?: string;
}

const CATEGORIES: [string[], string][] = [
  [['network', 'connect', 'connection_failed', 'upstream_unavailable'], '连接失败'],
  [['timeout', 'upstream_timeout'], '超时'],
  [['auth', 'unauthorized', 'forbidden'], '鉴权失败'],
  [['protocol', 'invalid_response', 'upstream_protocol_error'], '协议不兼容'],
  [['response_too_large', 'upstream_response_too_large', 'upstream_output_too_large'], '响应过大'],
  [['tool_conflict', 'name_conflict', 'tool_name_conflict'], '工具名冲突'],
  [['tool_limit', 'too_many_tools', 'tool_limit_exceeded'], '工具数超限'],
  [['empty_tools', 'no_tools'], '工具为空'],
];

/** 错误码 → 固定中文类别；无码返回空串（不显示 chip）。 */
export function checkCategory(code: string | undefined | null): string {
  const key = String(code || '').trim();
  if (!key) return '';
  for (const [codes, label] of CATEGORIES) if (codes.includes(key)) return label;
  return '未知错误';
}

export function checkStatusLabel(status: string, recovered?: boolean): string {
  if (recovered) return '检查已恢复';
  if (status === 'bad') return '检查失败';
  if (status === 'warn') return '检查有警告';
  if (status === 'on') return '检查通过';
  return '检查结果';
}

function normalizeDiff(raw: McpToolDiff | undefined): McpToolDiff | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const added = Array.isArray(raw.added) ? raw.added.map(String) : [];
  const removed = Array.isArray(raw.removed) ? raw.removed.map(String) : [];
  if (!added.length && !removed.length) return undefined;
  return {
    added,
    removed,
    toolCount: Number.isFinite(raw.toolCount) ? Number(raw.toolCount) : undefined,
  };
}

/** 读取 payload.diff ?? payload.result?.diff；只有 on 才保留。 */
export function normalizeCheckOutcome(
  payload: McpCheckResponse | undefined,
  options: { key: string; name: string; previousStatus?: string | null },
): CheckOutcome {
  const result = payload?.result;
  const status = String(result?.status || 'bad');
  const rawDiff = payload?.diff ?? result?.diff;
  const diff = status === 'on' ? normalizeDiff(rawDiff) : undefined;
  const previous = String(options.previousStatus || '').trim();
  // 只有“上次确实失败/警告”才算恢复；从未检查（unknown/空）不是恢复。
  const recovered = Boolean((previous === 'bad' || previous === 'warn') && status === 'on');
  return {
    key: options.key,
    name: options.name,
    status,
    toolCount: Number(result?.toolCount || 0),
    errorCode: result?.errorCode || undefined,
    error: result?.error || undefined,
    diff,
    recovered,
    checkedAt: result?.checkedAt || undefined,
  };
}

export function hasCheckFeedback(outcome: CheckOutcome): boolean {
  return Boolean(
    outcome.status !== 'on' ||
    outcome.recovered ||
    (outcome.diff?.added.length ?? 0) > 0 ||
    (outcome.diff?.removed.length ?? 0) > 0,
  );
}

export function diffCount(outcome: CheckOutcome): { added: number; removed: number } {
  return {
    added: outcome.diff?.added.length ?? 0,
    removed: outcome.diff?.removed.length ?? 0,
  };
}

/** toast 描述：保持原“N 个工具”，有 diff 时追加新增/删除。 */
export function checkDescriptionWithDiff(outcome: CheckOutcome, base: string): string {
  if (!outcome.diff) return base;
  const { added, removed } = diffCount(outcome);
  return `${base} · 新增 ${added} · 删除 ${removed}`;
}
