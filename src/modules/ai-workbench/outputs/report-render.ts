/*
 * 报表确定性模板（Phase 3 批次 2，R9 / R10 / AC-04）：
 * - 五类 × 三周期固定段落顺序与条数上限；数字全部来自 report-data 的同一次查询；
 * - 零模型、不补零、不推算：无数据段写「本期无数据」，保留期不足写覆盖说明，
 *   环比只在上期可得时出现，AI 费用标注「估算值（定格），非账单」；
 * - 用户派生名称逐值 safeLabel（剥控制字符 / 限长 / 敏感样式省略 / Markdown 中性化）。
 */
import { formatLocal } from './windows.js';
import { safeLabel } from './safe-text.js';
import { renderAiCostExtras } from './report-budget.js';
import type { ReportContext, ReportPayload } from './report-data.js';
import type { OutputReportKind } from './report-types.js';

export const REPORT_KIND_LABELS: Readonly<Record<OutputReportKind, string>> = Object.freeze({
  traffic: '流量报表',
  subscription_status: '订阅状态报表',
  ai_cost: 'AI 费用报表',
  health: '体检报表',
  host: '主机报表',
});

export interface RenderContext extends ReportContext {
  title: string;
}

const NO_DATA = '- 本期无数据';

function pct(value: number): string {
  return `${value.toFixed(2)}%`;
}

function cost(value: number): string {
  return String(Math.round(value * 1_000_000) / 1_000_000);
}

function header(ctx: RenderContext): string[] {
  const lines = [
    `# ${safeLabel(ctx.title, 64)}`,
    '',
    `- 报表类型：${REPORT_KIND_LABELS[ctx.kind]}`,
    `- 统计周期：${ctx.window.label}`,
    `- 统计窗口：${formatLocal(ctx.window.startMs)} 至 ${formatLocal(ctx.window.endMs)}（服务器本地时间）`,
    `- 生成时间：${formatLocal(ctx.now)}`,
  ];
  if (ctx.coverage.note) lines.push(`- 覆盖说明：${ctx.coverage.note}`);
  return lines;
}

function listSection(lines: string[], name: string, items: string[]): void {
  lines.push('', `## ${name}`);
  if (items.length === 0) lines.push(NO_DATA);
  else lines.push(...items);
}

function renderTraffic(
  ctx: RenderContext,
  payload: Extract<ReportPayload, { kind: 'traffic' }>,
): string[] {
  const { data } = payload;
  const lines = header(ctx);
  lines.push('', '## 总量');
  if (data.totals.requests === 0) lines.push(NO_DATA);
  else {
    lines.push(
      `- 请求数：${data.totals.requests}`,
      `- 流量字节：${data.totals.bytes}`,
      `- 错误数：${data.totals.errors}`,
      `- 错误率：${pct(data.totals.errorRate)}`,
    );
    if (data.previous) {
      const diff = data.totals.requests - data.previous.requests;
      const sign = diff > 0 ? '+' : '';
      const ratio = data.previous.requests > 0 ? pct((diff / data.previous.requests) * 100) : '—';
      lines.push(`- 环比：上期请求数 ${data.previous.requests}，变化 ${sign}${diff}（${ratio}）`);
    }
  }
  listSection(
    lines,
    '按类型',
    data.byKind.map(
      (item) =>
        `- ${safeLabel(item.kind, 40)}：请求 ${item.requests}，字节 ${item.bytes}，错误 ${item.errors}`,
    ),
  );
  listSection(
    lines,
    'Top 目标',
    data.targets.map(
      (item) =>
        `- ${safeLabel(item.targetName || '未命名目标', 80)}（${safeLabel(item.targetType || item.kind, 20)}）：请求 ${item.requests}，字节 ${item.bytes}，错误 ${item.errors}`,
    ),
  );
  listSection(
    lines,
    '趋势',
    data.trend.map(
      (item) =>
        `- ${formatLocal(item.at)}：请求 ${item.requests}，字节 ${item.bytes}，错误 ${item.errors}`,
    ),
  );
  lines.push('', '## AI 请求小计');
  if (data.totals.requests === 0) lines.push(NO_DATA);
  else lines.push(`- 请求数：${data.totals.aiRequests}`);
  return lines;
}

function renderSubscriptions(
  ctx: RenderContext,
  payload: Extract<ReportPayload, { kind: 'subscription_status' }>,
): string[] {
  const { data } = payload;
  const lines = header(ctx);
  lines.push('', '## 概览');
  if (data.overview.total === 0) lines.push(NO_DATA);
  else {
    const o = data.overview;
    lines.push(
      `- 订阅总数：${o.total}`,
      `- 已启用：${o.enabled}`,
      `- 正常：${o.ok}`,
      `- 失败：${o.failed}`,
      `- 未知：${o.unknown}`,
      `- 需关注：${o.attention}`,
      `- 流量预警：${o.flowWarn}`,
      `- 到期预警：${o.expireWarn}`,
    );
  }
  listSection(
    lines,
    '失败清单',
    data.failedList.map(
      (item) =>
        `- ${safeLabel(item.name, 80)}：失败（${safeLabel(item.errorKind || '未知原因', 40)}，${safeLabel(item.checkedAt, 40)}）`,
    ),
  );
  listSection(
    lines,
    '到期预警清单',
    data.expireList.map(
      (item) =>
        `- ${safeLabel(item.name, 80)}：${safeLabel(item.reason, 40)}（${safeLabel(item.checkedAt, 40)}）`,
    ),
  );
  listSection(
    lines,
    '窗口内体检次数',
    data.checkCountInWindow > 0 ? [`- 体检次数：${data.checkCountInWindow}`] : [],
  );
  return lines;
}

function renderAiCost(
  ctx: RenderContext,
  payload: Extract<ReportPayload, { kind: 'ai_cost' }>,
): string[] {
  const { data } = payload;
  const lines = header(ctx);
  lines.push('', '## 总费用');
  if (data.requests === 0) lines.push(NO_DATA, '- 费用说明：估算值（定格），非账单');
  else {
    lines.push(
      `- 费用估算：${cost(data.cost)}（估算值（定格），非账单）`,
      `- 请求数：${data.requests}`,
      `- 失败数：${data.errors}`,
    );
    if (data.previous) {
      lines.push(
        `- 环比：上期请求数 ${data.previous.requests}，上期费用估算 ${cost(data.previous.cost)}`,
      );
    }
  }
  const item = (row: { name: string; requests: number; errors: number; cost: number }): string =>
    `- ${safeLabel(row.name, 80)}：请求 ${row.requests}，失败 ${row.errors}，费用 ${cost(row.cost)}（估算值）`;
  listSection(lines, '按模型', data.byModel.map(item));
  listSection(lines, '按渠道', data.byChannel.map(item));
  listSection(lines, '按聚合', data.byAggregate.map(item));
  lines.push(...renderAiCostExtras(data.extras));
  return lines;
}

function roundLine(
  label: string,
  round: { at: string; total: number; passed: number; suspect: number; unknown: number } | null,
): string {
  if (!round) return `- ${label}：本期无数据`;
  return `- ${label}：最近一轮 ${safeLabel(round.at, 40)}，总数 ${round.total}，通过 ${round.passed}，疑似 ${round.suspect}，未知 ${round.unknown}`;
}

function renderHealth(
  ctx: RenderContext,
  payload: Extract<ReportPayload, { kind: 'health' }>,
): string[] {
  const { data } = payload;
  const lines = header(ctx);
  listSection(lines, '各类体检最近一轮', [
    roundLine('订阅体检', data.latest.subscription),
    roundLine('书源体检', data.latest.bookSource),
    roundLine('TVBox 体检', data.latest.tvbox),
  ]);
  const rounds = data.rounds;
  const roundItems: string[] = [];
  if (rounds.subscriptionChecks > 0)
    roundItems.push(`- 订阅体检次数：${rounds.subscriptionChecks}`);
  if (rounds.bookSourceRuns > 0) roundItems.push(`- 书源体检轮次：${rounds.bookSourceRuns}`);
  if (rounds.tvboxRuns > 0) roundItems.push(`- TVBox 体检轮次：${rounds.tvboxRuns}`);
  listSection(lines, '窗口内轮次统计', roundItems);
  listSection(
    lines,
    '疑似失效清单',
    data.suspects.map(
      (item) =>
        `- ${safeLabel(item.name || '未命名', 80)}（${safeLabel(item.type, 20)}，${safeLabel(item.checkedAt, 40)}）`,
    ),
  );
  return lines;
}

const HOST_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  online: '在线',
  offline: '离线',
  pending: '待接入',
});

function renderHost(
  ctx: RenderContext,
  payload: Extract<ReportPayload, { kind: 'host' }>,
): string[] {
  const { data } = payload;
  const lines = header(ctx);
  listSection(
    lines,
    '主机清单',
    data.hosts.map((item) => {
      const cpu = item.cpuPct === null ? '—' : `${Math.round(item.cpuPct)}%`;
      const mem = item.memoryPct === null ? '—' : `${Math.round(item.memoryPct)}%`;
      return `- ${safeLabel(item.name, 80)}${item.group ? `（${safeLabel(item.group, 20)}）` : ''}：${HOST_STATUS_LABELS[item.status] ?? item.status}，CPU ${cpu} / 内存 ${mem}，采集器 ${safeLabel(item.agentVersion, 40)}，告警${item.alertEnabled ? '开启' : '关闭'}`;
    }),
  );
  lines.push('', '## 在线 / 离线计数');
  if (data.counts.total === 0) lines.push(NO_DATA);
  else {
    lines.push(
      `- 在线：${data.counts.online}`,
      `- 离线：${data.counts.offline}`,
      `- 待接入：${data.counts.pending}`,
    );
  }
  listSection(
    lines,
    '窗口内离线次数',
    data.counts.total === 0 ? [] : [`- 离线次数：${data.offlineEvents}`],
  );
  lines.push('', '## 历史均值', '- 历史指标需启用 VictoriaMetrics，本期未提供');
  return lines;
}

/** 渲染完整 Markdown 报表正文（固定段落顺序，≤30 趋势点等上限由数据面保证）。 */
export function renderReportContent(ctx: RenderContext): string {
  const lines =
    ctx.payload.kind === 'traffic'
      ? renderTraffic(ctx, ctx.payload)
      : ctx.payload.kind === 'subscription_status'
        ? renderSubscriptions(ctx, ctx.payload)
        : ctx.payload.kind === 'ai_cost'
          ? renderAiCost(ctx, ctx.payload)
          : ctx.payload.kind === 'health'
            ? renderHealth(ctx, ctx.payload)
            : renderHost(ctx, ctx.payload);
  return `${lines.join('\n')}\n`;
}
