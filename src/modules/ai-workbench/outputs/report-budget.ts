/*
 * ai_cost 报表扩展三段（Phase 4 批 4，01 §4.9-l）：
 * - 保留既有四段输出逐字节不变，在「按聚合」之后追加调用质量 / 预算执行 / 按角色用量（工作台）；
 * - 调用质量与 analyze_ai_usage 共用 budget/quality.ts 同一纯函数与同一窗口定义；
 * - 预算执行为生成时刻当前北京时间日 / 月周期读数（非报表窗口）；无密钥名称 / 掩码 / 编号；
 * - 每段明细 ≤10 行；名称经 safeLabel；零模型、只读、受 OUTPUT_CONTENT_MAX_BYTES 上限约束。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { beijingDayKey } from '../../../shared/ai/budget-config.js';
import { BUDGET_NOTES, BUDGET_ROLE_USAGE_NOTE } from '../budget/copy.js';
import { readCallQuality, type CallQuality } from '../budget/quality.js';
import { readBudgetSnapshot } from '../budget/snapshot.js';
import { formatLocal, type ReportWindow } from './windows.js';
import { safeLabel } from './safe-text.js';
import type { CoverageInfo } from './report-data-shared.js';

export interface BudgetExecCounts {
  enforcement: boolean;
  aggregates: { configured: number; overLimit: number; warned: number; paused: number };
  keys: { withLimits: number; overLimit: number; warned: number };
  models: { budgetsConfigured: number };
  roles: { configured: number; overLimit: number; warned: number };
}

export interface RoleUsageRow {
  id: number;
  name: string;
  requests: number;
  tokensIn: number;
  tokensOut: number;
}

export interface AiCostExtras {
  quality: CallQuality;
  budget: BudgetExecCounts;
  roleUsage: RoleUsageRow[];
}

function statusFlags(rows: Array<{ day: { status: string }; month: { status: string } }>): {
  overLimit: number;
  warned: number;
  paused: number;
} {
  let overLimit = 0;
  let warned = 0;
  let paused = 0;
  for (const row of rows) {
    if (row.day.status === 'limit' || row.month.status === 'limit') overLimit += 1;
    else if (row.day.status === 'warn' || row.month.status === 'warn') warned += 1;
    else if (row.day.status === 'paused' || row.month.status === 'paused') paused += 1;
  }
  return { overLimit, warned, paused };
}

function budgetCounts(db: PlatformDatabase, now: number): BudgetExecCounts {
  const snapshot = readBudgetSnapshot(db, now);
  const aggFlags = statusFlags(snapshot.aggregates);
  const roleFlags = statusFlags(snapshot.workbenchRoles);
  return {
    enforcement: snapshot.enforcement,
    aggregates: {
      configured: snapshot.aggregates.filter((row) => row.budgetConfigured).length,
      ...aggFlags,
    },
    keys: { ...snapshot.accessKeys },
    models: { budgetsConfigured: snapshot.models.budgetsConfigured },
    roles: {
      configured: snapshot.workbenchRoles.filter((row) => row.budgetConfigured).length,
      overLimit: roleFlags.overLimit,
      warned: roleFlags.warned,
    },
  };
}

function readRoleUsage(db: PlatformDatabase, window: ReportWindow): RoleUsageRow[] {
  const startKey = beijingDayKey(window.startMs);
  const endKey = beijingDayKey(window.endMs - 1);
  const rows = db
    .prepare(
      `SELECT c.scope_id AS id, COALESCE(a.name, '') AS name,
              COALESCE(SUM(c.requests), 0) AS requests,
              COALESCE(SUM(c.tokens_in), 0) AS tokens_in,
              COALESCE(SUM(c.tokens_out), 0) AS tokens_out
         FROM ai_usage_counters c
         LEFT JOIN ai_workbench_agents a ON a.id = c.scope_id
        WHERE c.scope_type = 'workbench' AND c.period_type = 'day'
          AND c.period_key >= ? AND c.period_key <= ?
        GROUP BY c.scope_id
        ORDER BY requests DESC, c.scope_id ASC
        LIMIT 10`,
    )
    .all(startKey, endKey) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: Number(row.id) || 0,
    name: String(row.name ?? ''),
    requests: Number(row.requests) || 0,
    tokensIn: Number(row.tokens_in) || 0,
    tokensOut: Number(row.tokens_out) || 0,
  }));
}

export function gatherAiCostExtras(
  db: PlatformDatabase,
  window: ReportWindow,
  coverage: CoverageInfo,
  now: number,
): AiCostExtras {
  const quality = coverage.noData
    ? readCallQuality(db, window.endMs, window.endMs, now)
    : readCallQuality(db, coverage.effectiveStartMs, window.endMs, now);
  return {
    quality,
    budget: budgetCounts(db, now),
    roleUsage: coverage.noData ? [] : readRoleUsage(db, window),
  };
}

const NO_DATA = '- 本期无数据';

function pct(value: number): string {
  return `${value.toFixed(2)}%`;
}

function formatMs(value: number | null): string {
  return value === null ? '—' : `${Math.round(value)} 毫秒`;
}

function qualityLines(extras: AiCostExtras): string[] {
  const q = extras.quality;
  const lines: string[] = ['## 调用质量'];
  if (q.qualitySource === 'none' || q.requests === 0) {
    lines.push(NO_DATA);
    lines.push(
      `- 覆盖说明：${q.retentionPartial ? BUDGET_NOTES.retentionPartial : BUDGET_NOTES.qualityNone}`,
    );
    return lines;
  }
  if (q.retentionPartial) {
    lines.push(
      `- 覆盖说明：数据仅覆盖 ${formatLocal(q.logWindowStartMs)} 至 ${formatLocal(q.logWindowEndMs)}`,
    );
  }
  lines.push(
    `- 成功率：${pct(q.successRate ?? 0)}（请求 ${q.requests}，失败 ${q.errors}）`,
    `- 错误率：${pct(q.errorRate ?? 0)}；平均延迟 ${formatMs(q.latencyAvgMs)}，P95 延迟 ${formatMs(q.latencyP95Ms)}`,
    `- 重试 / 切换占比：${pct(q.retryShare ?? 0)}；估算占比：${pct(q.estimatedShare ?? 0)}`,
  );
  const categories = q.errorCategories.length
    ? q.errorCategories
        .slice(0, 5)
        .map((item) => `${safeLabel(item.category, 40)} ${item.count}`)
        .join('、')
    : '无';
  lines.push(`- 错误类别 Top 5：${categories}`);
  return lines;
}

function budgetLines(extras: AiCostExtras): string[] {
  const b = extras.budget;
  const lines: string[] = ['## 预算执行'];
  lines.push('- 口径：为生成时刻的当前日 / 月周期读数（北京时间），非本报表窗口');
  const totalConfigured =
    b.aggregates.configured + b.keys.withLimits + b.models.budgetsConfigured + b.roles.configured;
  if (totalConfigured === 0) {
    lines.push('- 未配置预算');
    return lines;
  }
  if (!b.enforcement) lines.push('- 预算执行已关闭');
  const paused = b.aggregates.paused > 0 ? `，暂停 ${b.aggregates.paused} 个` : '';
  lines.push(
    `- 聚合预算：已配置 ${b.aggregates.configured} 个，超限 ${b.aggregates.overLimit} 个，预警 ${b.aggregates.warned} 个${paused}`,
    `- 访问密钥限额：已配置 ${b.keys.withLimits} 个，超限 ${b.keys.overLimit} 个，预警 ${b.keys.warned} 个`,
    `- 模型预算：已配置 ${b.models.budgetsConfigured} 个（只保存不执行）`,
    `- 工作台角色预算：已配置 ${b.roles.configured} 个，超限 ${b.roles.overLimit} 个，预警 ${b.roles.warned} 个`,
  );
  return lines;
}

function roleUsageLines(extras: AiCostExtras): string[] {
  const lines: string[] = ['## 按角色用量（工作台）'];
  if (extras.roleUsage.length === 0) lines.push(NO_DATA);
  else {
    for (const row of extras.roleUsage.slice(0, 10)) {
      const name = row.name ? safeLabel(row.name, 80) : `#${row.id}`;
      lines.push(
        `- ${name}：请求 ${row.requests}，输入用量 ${row.tokensIn}，输出用量 ${row.tokensOut}`,
      );
    }
  }
  lines.push(`- ${BUDGET_ROLE_USAGE_NOTE}`);
  return lines;
}

/** 追加在「按聚合」之后的固定三段（顺序固定，段间空行）。 */
export function renderAiCostExtras(extras: AiCostExtras): string[] {
  return ['', ...qualityLines(extras), '', ...budgetLines(extras), '', ...roleUsageLines(extras)];
}
