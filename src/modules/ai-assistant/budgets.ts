import { HttpError } from '../../infra/errors.js';

/** 任务预算定义（轮次/工具调用/时间/工具结果字符数）。 */
type TaskBudgetDef = {
  maxRounds: number;
  maxToolCalls: number;
  budgetMs: number;
  toolResultChars: number;
};

/** 预算提示入参视图：stopReason/task 为运行期判定字段，其余参与文案。 */
type BudgetNoticeInput = {
  task?: unknown;
  stopReason?: unknown;
  maxRounds: number;
  maxToolCalls: number;
  budgetMs: number;
};

/** 设置读取 seam：调用前用 typeof 判定（与 base 同一条件）。 */
type SettingGetter = (key: string, fallback?: unknown) => unknown;

/**
 * 任务型循环预算（1.31.0）。轮次/工具调用次数按任务固定；时间预算默认受
 * 同步请求安全上限 180s 约束，只有部署确认代理/前端超时 ≥300s 后才放开。
 */
export const AI_TASK_KEYS = ['chat', 'diagnose', 'generate_source'];
export const AI_TASK_LABELS: Record<string, string> = {
  chat: '对话',
  diagnose: '诊断',
  generate_source: '生成配置',
};
export const AI_SYNC_BUDGET_CAP_MS = 180_000;
export const AI_PROXY_TIMEOUT_CONFIRMED_KEY = 'ai_proxy_timeout_confirmed';

export const AI_TASK_BUDGETS: Readonly<Record<string, Readonly<TaskBudgetDef>>> = Object.freeze({
  chat: Object.freeze({
    maxRounds: 6,
    maxToolCalls: 12,
    budgetMs: 170_000,
    toolResultChars: 12_000,
  }),
  diagnose: Object.freeze({
    maxRounds: 10,
    maxToolCalls: 20,
    budgetMs: 240_000,
    toolResultChars: 20_000,
  }),
  generate_source: Object.freeze({
    maxRounds: 16,
    maxToolCalls: 30,
    budgetMs: 300_000,
    toolResultChars: 32_000,
  }),
});

/** 设置读取形参可能是任意注入值；只按 base 的 typeof 判定后调用。 */
function asSettingGetter(value: unknown): SettingGetter | null {
  return typeof value === 'function' ? (value as SettingGetter) : null;
}

export function isProxyTimeoutConfirmed(getSetting: unknown = null) {
  const readSetting = asSettingGetter(getSetting);
  const stored = readSetting ? readSetting(AI_PROXY_TIMEOUT_CONFIRMED_KEY, '0') : '0';
  const raw = process.env.SUB_DECK_AI_PROXY_TIMEOUT_CONFIRMED ?? stored;
  return (
    String(raw || '')
      .trim()
      .toLowerCase() === '1' ||
    String(raw || '')
      .trim()
      .toLowerCase() === 'true'
  );
}

export function normalizeAiTask(task: unknown): string {
  if (task === undefined || task === null || task === '') return 'chat';
  const value = String(task).trim();
  if (!AI_TASK_KEYS.includes(value)) {
    throw new HttpError(
      400,
      `不支持的任务类型：${value}（可选 chat / diagnose / generate_source）`,
    );
  }
  return value;
}

export function getAiTaskBudget(
  task: unknown,
  { getSetting = null }: { getSetting?: unknown } = {},
) {
  const key = normalizeAiTask(task);
  const def = AI_TASK_BUDGETS[key];
  const confirmed = isProxyTimeoutConfirmed(getSetting);
  // 仅 300s 任务需要部署确认代理超时；240s 诊断预算按 AC-34 保留。
  const budgetMs = def.budgetMs > 240_000 && !confirmed ? AI_SYNC_BUDGET_CAP_MS : def.budgetMs;
  return {
    task: key,
    label: AI_TASK_LABELS[key],
    maxRounds: def.maxRounds,
    maxToolCalls: def.maxToolCalls,
    budgetMs,
    declaredBudgetMs: def.budgetMs,
    toolResultChars: def.toolResultChars,
    capped: budgetMs < def.budgetMs,
    longTaskConfirmed: confirmed,
  };
}

export function toolResultLimit(budget: { toolResultChars: number }, toolName: string): number {
  const limit = budget.toolResultChars;
  return toolName === 'fetch_raw' ? Math.max(limit, 64_000) : limit;
}

export const BUDGET_STOP_TEXT: Record<string, string> = {
  rounds: '模型轮次已达上限',
  tool_calls: '工具调用次数已达上限',
  time: '任务时间预算已达上限',
  error: '模型请求失败',
};

export function composeBudgetNotice(reply: string, budget: BudgetNoticeInput): string {
  // 边界：stopReason 由 makeBudgetInfo 产出（固定字符串）；base 直接把任意值交给 includes 判定。
  const stopReason = budget.stopReason as string;
  if (!['rounds', 'tool_calls', 'time', 'error'].includes(stopReason)) return reply;
  const reason = BUDGET_STOP_TEXT[stopReason] || '预算已达上限';
  const done = String(reply || '').trim() || '已整理当前工具调用得到的结果。';
  const suggestion =
    budget.task === 'generate_source'
      ? '缩小生成范围（例如一次只处理一个源或少量条目）后重试，或先让助手完成诊断再生成。'
      : '缩小问题范围、补充目标资源/站点后重试，或先执行只读诊断再继续。';
  return `已完成：${done}\n未完成：${reason}（${budget.maxRounds} 轮 / ${budget.maxToolCalls} 次调用 / ${Math.round(
    budget.budgetMs / 1000,
  )}s），本轮未完成全部计划。\n建议下一步：${suggestion}`;
}
