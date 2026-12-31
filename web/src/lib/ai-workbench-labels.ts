/**
 * AI 工作台共享文案（Phase 4 批 5，02-ui §3.7 / §9）：
 * 反馈原因码、预算六字段与日期短格式；工作台页与设置页共同引用（页面之间不互相 import）。
 */

export type FeedbackReason =
  'inaccurate' | 'incomplete' | 'irrelevant' | 'too_slow' | 'unsafe' | 'tool_error' | 'other';

/** 反馈原因码（仅点踩可用，顺序冻结）。 */
export const FEEDBACK_REASONS: ReadonlyArray<{ value: FeedbackReason; label: string }> = [
  { value: 'inaccurate', label: '不准确' },
  { value: 'incomplete', label: '不完整' },
  { value: 'irrelevant', label: '答非所问' },
  { value: 'too_slow', label: '太慢' },
  { value: 'unsafe', label: '不安全' },
  { value: 'tool_error', label: '工具出错' },
  { value: 'other', label: '其他' },
];

export const FEEDBACK_REASON_LABELS: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(FEEDBACK_REASONS.map((item) => [item.value, item.label])),
);

/** 预算维度中文名（四维 + 日 / 月 Token；与后端 BUDGET_HARD_LIMITS / AGENT_BUDGET_TOKEN_MAX 同范围）。 */
export const BUDGET_DIMENSION_LABELS: Readonly<Record<string, string>> = {
  rounds: '轮次',
  toolCalls: '工具调用',
  durationSeconds: '时长',
  maxTokens: 'Token',
  dailyTokens: '日 Token',
  monthlyTokens: '月 Token',
};

export interface BudgetFieldSpec {
  key: 'rounds' | 'toolCalls' | 'durationSeconds' | 'maxTokens' | 'dailyTokens' | 'monthlyTokens';
  label: string;
  hint: string;
  min: number;
  max: number;
  /** 摘要中的显示名（如「时长 300 秒」）。 */
  summaryLabel: string;
}

/** 角色表单预算六字段（顺序固定：轮次 → 工具调用 → 时长 → Token → 日 Token → 月 Token）。 */
export const BUDGET_FIELDS: readonly BudgetFieldSpec[] = [
  { key: 'rounds', label: '轮次', hint: '1–50', min: 1, max: 50, summaryLabel: '轮次' },
  {
    key: 'toolCalls',
    label: '工具调用',
    hint: '1–200',
    min: 1,
    max: 200,
    summaryLabel: '工具调用',
  },
  {
    key: 'durationSeconds',
    label: '时长·秒',
    hint: '1–1800',
    min: 1,
    max: 1800,
    summaryLabel: '时长',
  },
  {
    key: 'maxTokens',
    label: 'Token',
    hint: '1–1000000',
    min: 1,
    max: 1_000_000,
    summaryLabel: 'Token',
  },
  {
    key: 'dailyTokens',
    label: '日 Token',
    hint: '0–1000000000',
    min: 0,
    max: 1_000_000_000,
    summaryLabel: '日 Token',
  },
  {
    key: 'monthlyTokens',
    label: '月 Token',
    hint: '0–1000000000',
    min: 0,
    max: 1_000_000_000,
    summaryLabel: '月 Token',
  },
];

/** 角色行预算摘要（已设键按固定顺序列出；空则「预算默认」）。 */
export function budgetSummaryOf(policy: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const field of BUDGET_FIELDS) {
    const value = policy[field.key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      const suffix = field.key === 'durationSeconds' ? ' 秒' : '';
      parts.push(`${field.summaryLabel} ${value}${suffix}`);
    }
  }
  return parts.length > 0 ? parts.join(' · ') : '预算默认';
}

/** 反馈条目时间（YYYY/MM/DD HH:mm，本地时区）。 */
export function formatDateTimeShort(ms: number): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const date = new Date(ms);
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
