/*
 * 报表投递摘要关键数字与异常项（Phase 3 批次 2，R11 / AC-05）：
 * 与正文同一次查询结果；数字由代码渲染，每类 3–6 条关键数字、至多 3 条异常项；
 * 空数据时写「本期无数据」；异常项仅含代码生成的数字与固定文案。
 */
import type { ReportContext } from './report-data.js';

function pct(value: number): string {
  return `${value.toFixed(2)}%`;
}

function cost(value: number): string {
  return String(Math.round(value * 1_000_000) / 1_000_000);
}

export interface ReportSummaryLines {
  keyLines: string[];
  anomalyLines: string[];
}

/** 投递摘要的关键数字（3–6 条）与异常项（至多 3 条）；与正文同一次查询结果。 */
export function renderReportSummaryLines(ctx: ReportContext): ReportSummaryLines {
  const kind = ctx.payload.kind;
  if (kind === 'traffic') return summaryTraffic(ctx.payload.data);
  if (kind === 'subscription_status') return summarySubscription(ctx.payload.data);
  if (kind === 'ai_cost') return summaryAiCost(ctx.payload.data);
  if (kind === 'health') return summaryHealth(ctx.payload.data);
  return summaryHost(ctx.payload.data);
}

function summaryTraffic(
  d: Extract<ReportContext['payload'], { kind: 'traffic' }>['data'],
): ReportSummaryLines {
  if (d.totals.requests === 0) return { keyLines: ['本期无数据'], anomalyLines: [] };
  const keyLines = [
    `请求数：${d.totals.requests}`,
    `流量字节：${d.totals.bytes}`,
    `错误数：${d.totals.errors}`,
    `错误率：${pct(d.totals.errorRate)}`,
    `AI 请求数：${d.totals.aiRequests}`,
  ];
  const anomalies: string[] = [];
  if (d.totals.errors > 0) anomalies.push(`错误请求 ${d.totals.errors} 次`);
  if (d.totals.errorRate >= 1) anomalies.push(`错误率 ${pct(d.totals.errorRate)}`);
  if (d.previous) {
    const diff = d.totals.requests - d.previous.requests;
    anomalies.push(`请求数较上期 ${diff >= 0 ? '+' : ''}${diff}`);
  }
  return { keyLines, anomalyLines: anomalies.slice(0, 3) };
}

function summarySubscription(
  d: Extract<ReportContext['payload'], { kind: 'subscription_status' }>['data'],
): ReportSummaryLines {
  if (d.overview.total === 0) return { keyLines: ['本期无数据'], anomalyLines: [] };
  const o = d.overview;
  const anomalies: string[] = [];
  if (o.failed > 0) anomalies.push(`失败订阅 ${o.failed} 个`);
  if (o.expireWarn > 0) anomalies.push(`到期预警 ${o.expireWarn} 个`);
  if (o.flowWarn > 0) anomalies.push(`流量预警 ${o.flowWarn} 个`);
  return {
    keyLines: [
      `订阅总数：${o.total}`,
      `已启用：${o.enabled}`,
      `正常：${o.ok}`,
      `失败：${o.failed}`,
      `需关注：${o.attention}`,
    ],
    anomalyLines: anomalies.slice(0, 3),
  };
}

function summaryAiCost(
  d: Extract<ReportContext['payload'], { kind: 'ai_cost' }>['data'],
): ReportSummaryLines {
  if (d.requests === 0) return { keyLines: ['本期无数据'], anomalyLines: [] };
  const anomalies: string[] = [];
  if (d.errors > 0) anomalies.push(`失败请求 ${d.errors} 次`);
  anomalies.push('费用为估算值（定格），非账单');
  return {
    keyLines: [`请求数：${d.requests}`, `失败数：${d.errors}`, `费用估算：${cost(d.cost)}`],
    anomalyLines: anomalies.slice(0, 3),
  };
}

function summaryHealth(
  d: Extract<ReportContext['payload'], { kind: 'health' }>['data'],
): ReportSummaryLines {
  const totalRounds = d.rounds.subscriptionChecks + d.rounds.bookSourceRuns + d.rounds.tvboxRuns;
  if (totalRounds === 0 && d.suspects.length === 0 && !d.latest.bookSource && !d.latest.tvbox) {
    return { keyLines: ['本期无数据'], anomalyLines: [] };
  }
  const anomalies: string[] = [];
  if (d.suspects.length > 0) anomalies.push(`疑似失效 ${d.suspects.length} 项`);
  if (d.latest.bookSource?.suspect) anomalies.push(`书源疑似 ${d.latest.bookSource.suspect}`);
  return {
    keyLines: [
      `订阅体检次数：${d.rounds.subscriptionChecks}`,
      `书源体检轮次：${d.rounds.bookSourceRuns}`,
      `TVBox 体检轮次：${d.rounds.tvboxRuns}`,
      `疑似失效：${d.suspects.length}`,
    ],
    anomalyLines: anomalies.slice(0, 3),
  };
}

function summaryHost(
  d: Extract<ReportContext['payload'], { kind: 'host' }>['data'],
): ReportSummaryLines {
  if (d.counts.total === 0) return { keyLines: ['本期无数据'], anomalyLines: [] };
  const anomalies: string[] = [];
  if (d.counts.offline > 0) anomalies.push(`离线主机 ${d.counts.offline} 台`);
  if (d.offlineEvents > 0) anomalies.push(`离线断档 ${d.offlineEvents} 次`);
  return {
    keyLines: [
      `主机总数：${d.counts.total}`,
      `在线：${d.counts.online}`,
      `离线：${d.counts.offline}`,
      `待接入：${d.counts.pending}`,
    ],
    anomalyLines: anomalies.slice(0, 3),
  };
}
