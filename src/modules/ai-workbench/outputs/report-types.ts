/*
 * 产出引擎类型与窗口辅助（纯类型，打破 windows.ts ↔ report-types.ts 的运行时环）。
 */
export type OutputReportKind = 'traffic' | 'subscription_status' | 'ai_cost' | 'health' | 'host';
export type OutputReportPeriod = 'day' | 'week' | 'month';
