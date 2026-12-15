/** 预算刻度计算（纯函数，便于单测）。 */
export interface BudgetTick {
  at: number;
  label: string;
  tone: 'accent' | 'warn' | 'danger';
}

export function budgetTicks(softPercent: number): BudgetTick[] {
  const soft = Math.min(95, Math.max(50, Number(softPercent) || 80));
  if (soft === 50) {
    return [
      { at: 50, label: '50% 软告警', tone: 'warn' },
      { at: 100, label: '100% 硬限额', tone: 'danger' },
    ];
  }
  return [
    { at: 50, label: '50% 提示', tone: 'accent' },
    { at: soft, label: `${soft}% 软告警`, tone: 'warn' },
    { at: 100, label: '100% 硬限额', tone: 'danger' },
  ];
}
