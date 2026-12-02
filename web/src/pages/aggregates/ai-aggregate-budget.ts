import type { BudgetForm } from './aggregate-model';

export function budgetSummaryText(budget: BudgetForm): string {
  const parts: string[] = [];
  if (budget.dailyTokens.trim()) parts.push(`日 Token ${budget.dailyTokens}`);
  if (budget.monthlyTokens.trim()) parts.push(`月 Token ${budget.monthlyTokens}`);
  if (budget.dailyCost.trim()) parts.push(`日 $${budget.dailyCost}`);
  if (budget.monthlyCost.trim()) parts.push(`月 $${budget.monthlyCost}`);
  if (!budget.enabled && !parts.length) return '未启用';
  return parts.length ? parts.join(' · ') : '启用且未设上限';
}
