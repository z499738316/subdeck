import type { JsonObject } from '@/lib/api-types';

const STEP_ERROR_LABELS: Record<string, string> = {
  timeout: '超时',
  rate_limited: '限流',
  tool_disabled: '已禁用',
  unsupported_rule: '不支持',
  unsupported_type: '不支持',
  unsupported_spider: '不支持',
  tool_budget_exhausted: '预算用尽',
};

const NORMAL_STOP_REASONS = new Set(['', 'done', 'completed', 'legacy_fallback']);

export interface AiBudgetInfo {
  task?: string;
  rounds?: number;
  maxRounds?: number;
  toolCalls?: number;
  maxToolCalls?: number;
  elapsedMs?: number;
  budgetMs?: number;
  stopReason?: string;
  completed?: string[];
  unfinished?: string[];
  nextSteps?: string[];
  [key: string]: unknown;
}

export interface AiBudgetView {
  title: string;
  completed: string[];
  unfinished: string[];
  nextSteps: string[];
  canDiagnose: boolean;
}

export function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

export function stepsMeta(steps: JsonObject[]): {
  label: string;
  failed: number;
  truncated: number;
} {
  const failed = steps.filter((step) => step.ok === false).length;
  const truncated = steps.filter((step) => step.truncated === true).length;
  const parts = [`执行了 ${steps.length} 步`, failed ? `${failed} 步失败` : ''];
  if (truncated) parts.push(`${truncated} 条结果截断`);
  return { label: parts.filter(Boolean).join(' · '), failed, truncated };
}

export function stepBadges(step: JsonObject): string[] {
  const badges: string[] = [];
  if (step.truncated) badges.push('已截断');
  const errorCode = String(step.errorCode ?? '');
  if (errorCode && STEP_ERROR_LABELS[errorCode]) badges.push(STEP_ERROR_LABELS[errorCode]);
  if (step.ok === false && !STEP_ERROR_LABELS[errorCode]) badges.push('失败');
  return badges;
}

export function stepText(step: JsonObject, key: string): string {
  const value = step[key];
  return typeof value === 'string' ? value : '';
}

export function budgetView(budget: AiBudgetInfo | null | undefined): AiBudgetView | null {
  const stopReason = String(budget?.stopReason ?? '');
  if (!budget || NORMAL_STOP_REASONS.has(stopReason)) return null;
  const task = (budget.task as string) || 'chat';
  const titleMap: Record<string, string> = {
    rounds: `达到轮次上限（${numberValue(budget.rounds)}/${numberValue(budget.maxRounds)}）`,
    calls: `达到工具调用上限（${numberValue(budget.toolCalls)}/${numberValue(budget.maxToolCalls)}）`,
    tool_calls: `达到工具调用上限（${numberValue(budget.toolCalls)}/${numberValue(budget.maxToolCalls)}）`,
    time: `达到时间上限（${Math.round(numberValue(budget.elapsedMs) / 1000)}s / ${Math.round(
      numberValue(budget.budgetMs) / 1000,
    )}s）`,
    error: '任务中止',
  };
  const lists = (value: unknown, fallback: string): string[] => {
    if (!Array.isArray(value) || !value.length) return [fallback];
    return value.map((item) => String(item)).filter(Boolean);
  };
  return {
    title: titleMap[stopReason] ?? '任务未完成',
    completed: lists(budget.completed, `已执行 ${numberValue(budget.toolCalls)} 次工具调用`),
    unfinished: lists(budget.unfinished, '受预算限制，本轮未完成全部计划'),
    nextSteps: lists(
      budget.nextSteps,
      task === 'generate_source'
        ? '缩小生成范围后重试，或先做诊断。'
        : '缩小问题范围后重试，或改用「诊断」。',
    ),
    canDiagnose: task !== 'diagnose',
  };
}
