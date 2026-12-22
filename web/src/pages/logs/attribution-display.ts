/*
 * AI 失败链路归因展示格式化纯函数：文案、徽标与序号/掩码组合。
 */
import { formatCost, formatMs, formatNumber } from '@/lib/format';
import { attributionResultLabel, attributionResultTone } from './attribution-labels';
import type {
  AttributionAttempt,
  AttributionCandidate,
  AttributionData,
} from './attribution-model';

export function resourceText(name: string, slug: string): string {
  return [name, slug].filter(Boolean).join(' · ') || '—';
}

export function modelText(model: string, upstreamModel: string): string {
  if (model && upstreamModel && model !== upstreamModel) return `${model} → ${upstreamModel}`;
  return model || upstreamModel || '—';
}

export function maskedAccessKeyLabel(id: number | null, name: string, mask: string): string {
  if (!id) return name || '—';
  if (!name) return mask ? `#${id} · ${mask}` : `#${id}`;
  return mask ? `${name} (#${id}) · ${mask}` : `${name} (#${id})`;
}

export function upstreamKeyText(
  ordinal: number | null,
  id: number | null,
  name: string,
  prefix: string,
): string {
  if (ordinal === null) return '—';
  if (ordinal === 0) return '#0 · 无需鉴权';
  const parts = [`#${ordinal}`];
  if (name) parts.push(id ? `${name} (#${id})` : name);
  else if (id) parts.push(`#${id}`);
  if (prefix) parts.push(prefix);
  return parts.join(' · ');
}

/**
 * 「最终候选 / 最终尝试」行文案（AC-04）：`#N · 资源名称 · 对外模型`；
 * 缺失段连同分隔符一起省略、不留占位，名称全缺回退 `#N`；
 * 未进入候选 / 未触达上游返回空态文案。
 */
export function finalStepText(
  label: string,
  index: number | null,
  emptyText: string,
  resourceName: string,
  model: string,
): string {
  if (!index) return emptyText;
  const parts = [`#${index}`, resourceName, model].filter(Boolean);
  return `${label} ${parts.join(' · ')}`;
}

export function candidateTypeText(modelType: string, targetType: string): string {
  const parts = [modelType, targetType].filter(Boolean);
  const unique = [...new Set(parts)];
  return unique.join(' / ') || '—';
}

export function candidatePriorityText(priority: number | null, weight: number | null): string {
  const parts: string[] = [];
  if (priority !== null) parts.push(`优先级 ${priority}`);
  if (weight !== null) parts.push(`权重 ${weight}`);
  return parts.join(' · ') || '—';
}

export function tokenSummary(
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
): string | null {
  if (!inputTokens && !outputTokens && !cacheReadTokens && !cacheWriteTokens) return null;
  return `↓${formatNumber(inputTokens)} ↑${formatNumber(outputTokens)} · 缓存 读 ${formatNumber(
    cacheReadTokens,
  )} / 写 ${formatNumber(cacheWriteTokens)}`;
}

export function attributionCostText(cost: number | null, costUnknown: number): string {
  if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) return formatCost(cost);
  if (costUnknown > 0 || cost === null) return '费用未知';
  return '—';
}

export function attributionDurationText(durationMs: number): string {
  return formatMs(durationMs);
}

export function statusTone(status: number): 'success' | 'danger' | 'neutral' {
  if (!status) return 'neutral';
  return status < 400 ? 'success' : 'danger';
}

export interface AttributionBadgeSpec {
  label: string;
  tone: 'success' | 'danger' | 'warn' | 'info' | 'neutral';
}

export function resultBadge(result: string): AttributionBadgeSpec {
  return {
    label: attributionResultLabel(result),
    tone: attributionResultTone(result) as AttributionBadgeSpec['tone'],
  };
}

export function attemptBadges(
  attempt: Pick<AttributionAttempt, 'index' | 'retry' | 'failover' | 'streamError'>,
  candidateMode: string,
  position: number = attempt.index - 1,
): AttributionBadgeSpec[] {
  const badges: AttributionBadgeSpec[] = [];
  const first = position === 0 || attempt.index === 1;
  if (!first && attempt.retry) badges.push({ label: '重试', tone: 'info' });
  if (!first && attempt.failover) {
    badges.push({
      label: candidateMode === 'primary_backup' ? '主备切换' : '切换候选',
      tone: 'warn',
    });
  }
  if (attempt.streamError) badges.push({ label: '流式错误', tone: 'warn' });
  return badges;
}

export function candidateModeOf(
  candidates: AttributionCandidate[],
  candidateIndex: number,
): string {
  return candidates.find((candidate) => candidate.index === candidateIndex)?.mode || '';
}

export function candidatesHeading(count: number, total: number): string {
  if (count < total) return `候选列表（显示前 ${count} / 共 ${total} 项）`;
  return `候选列表（共 ${total} 项）`;
}

export function attemptsHeading(count: number, total: number): string {
  if (count < total) return `尝试时间线（显示前 ${count} / 共 ${total} 次）`;
  return `尝试时间线（共 ${total} 次）`;
}

export function truncationLine(
  data: Pick<AttributionData, 'candidates' | 'attempts' | 'candidatesTotal' | 'attemptsTotal'>,
): string {
  return `候选显示 ${data.candidates.length} / 共 ${data.candidatesTotal}，尝试显示 ${data.attempts.length} / 共 ${data.attemptsTotal}`;
}

export function abortStageText(stage: string): string {
  if (!stage) return '—';
  const map: Record<string, string> = {
    pre_upstream: '请求上游前',
    awaiting_upstream_headers: '等待上游响应头',
    upstream_responded: '上游已响应',
    streaming: '流式传输中',
    writing_response: '写回响应中',
    unknown: '未知',
  };
  return map[stage] || stage;
}
