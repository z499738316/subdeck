/*
 * 报表数据面查询入口（Phase 3 批次 2，R4 / R8 / AC-04）：
 * - 五类报表（traffic / subscription_status / ai_cost / health / host）全部只读本地库，
 *   零模型、零出站；窗口 [start, end) 由 windows.ts 按服务器本地时间计算；
 * - 访问日志按 SQL 聚合（按时间桶 GROUP BY 绑定参数），不把原始行载入 JS；
 * - 保留期口径：settings.log_retention_days（默认 90 天）→ 覆盖起点 = now - days；
 *   窗口起点早于覆盖起点时只在覆盖范围内取数并标注「数据仅覆盖 X 至 Y」；
 *   窗口完全落在保留期之前 → 本期无数据；
 * - 查询列显式，不读取 slug / path / ip / user_agent / access_key_* / *_cipher；
 *   对象名称在渲染层经 safeLabel 净化。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { localDayKey, reportWindowOf, type ReportWindow } from './windows.js';
import {
  coverageOf,
  logRetentionDaysOf,
  AI_COST_VALUE_EXPR,
  RETENTION_DEFAULT_DAYS,
  type CoverageInfo,
} from './report-data-shared.js';
import {
  trafficReport,
  aiCostReport,
  type TrafficReportData,
  type AiCostReportData,
} from './report-data-access.js';
import {
  subscriptionReport,
  healthReport,
  hostReport,
  type SubscriptionReportData,
  type HealthReportData,
  type HostReportData,
} from './report-data-misc.js';
import type { OutputReportKind, OutputReportPeriod } from './report-types.js';

export { logRetentionDaysOf, coverageOf, AI_COST_VALUE_EXPR, RETENTION_DEFAULT_DAYS, localDayKey };
export type {
  CoverageInfo,
  TrafficReportData,
  AiCostReportData,
  SubscriptionReportData,
  HealthReportData,
  HostReportData,
  OutputReportKind,
  OutputReportPeriod,
};

export type ReportPayload =
  | { kind: 'traffic'; data: TrafficReportData }
  | { kind: 'subscription_status'; data: SubscriptionReportData }
  | { kind: 'ai_cost'; data: AiCostReportData }
  | { kind: 'health'; data: HealthReportData }
  | { kind: 'host'; data: HostReportData };

export interface ReportContext {
  kind: OutputReportKind;
  period: OutputReportPeriod;
  now: number;
  window: ReportWindow;
  coverage: CoverageInfo;
  payload: ReportPayload;
}

export function gatherReportContext(
  db: PlatformDatabase,
  kind: OutputReportKind,
  period: OutputReportPeriod,
  now: number,
): ReportContext {
  const window = reportWindowOf(period, now);
  const coverage = coverageOf(db, window, now);
  const payload: ReportPayload =
    kind === 'traffic'
      ? { kind, data: trafficReport(db, window, coverage) }
      : kind === 'ai_cost'
        ? { kind, data: aiCostReport(db, window, coverage, now) }
        : kind === 'subscription_status'
          ? { kind, data: subscriptionReport(db, window, coverage, now) }
          : kind === 'health'
            ? { kind, data: healthReport(db, window, coverage) }
            : { kind, data: hostReport(db, window, coverage, now) };
  return { kind, period, now, window, coverage, payload };
}
