/**
 * 工作台纯映射（批次 4，R11/T18-03）：状态文字、是否二次确认、是否可重试、失败类别
 * 全部取后端字段；本文件只维护两张展示映射（类别 → 主按钮文字、失败类别 → 文案）
 * 与对象类型 → 站内路由的固定映射（T17-03：实参不得来自后端字符串）。
 */
import type { AiWorkbenchProposalResponse } from '@/lib/contracts/generated';
import { BUDGET_DIMENSION_LABELS } from '@/lib/ai-workbench-labels';

export type ProposalView = AiWorkbenchProposalResponse['data'];
export type ProposalKind = ProposalView['kind'];
export type ProposalStatus = ProposalView['status'];
export type ProposalRisk = ProposalView['risk'];

/** 类别 → 主按钮文字（02-ui §6.7；资源类措辞按 01 S1 未确认沿用「创建并启用」）。 */
const KIND_PRIMARY_LABEL: Record<ProposalKind, string> = {
  create: '创建并启用',
  update: '确认修改',
  delete: '确认删除',
  toggle: '批准并执行',
  merge: '批准并执行',
  batch: '批准并执行',
  config: '批准并执行',
};

/** 删除类风险也用「确认删除」（批量删除）。 */
export function primaryActionLabel(proposal: ProposalView): string {
  if (proposal.risk === 'delete') return '确认删除';
  return KIND_PRIMARY_LABEL[proposal.kind];
}

/** 次按钮「查看改动与影响 / 查看内容」按类别（待审批态）。 */
export function inspectActionLabel(proposal: ProposalView): string {
  if (proposal.kind === 'create') return '修改描述';
  if (proposal.risk === 'delete' || proposal.kind === 'delete' || proposal.kind === 'batch')
    return '查看内容';
  return '查看改动与影响';
}

/** 是否带「不可恢复」标记：删除类，但批量删除资源（TVBox 站点）走条件式恢复路径例外。 */
export function isIrrecoverable(proposal: ProposalView): boolean {
  const batchResource = proposal.kind === 'batch' && proposal.targetType === 'resource';
  return proposal.risk === 'delete' && !batchResource;
}

/** 计划步骤受阻固定文案（Phase 4 批 6，裁决 4 逐字）。 */
export const PLAN_STEP_BLOCKED_TEXT = '前序步骤尚未执行完成，请按顺序确认';
export const PLAN_STOPPED_TEXT = '计划停在某个步骤，请先处理该步骤或取消剩余步骤';

/** 计划状态 → 标签色（文字取后端 statusLabel）。 */
export function planTone(status: string): StatusTone {
  if (status === 'pending') return 'warn';
  if (status === 'partial' || status === 'executing') return 'accent';
  if (status === 'stopped') return 'danger';
  if (status === 'completed') return 'success';
  return 'neutral';
}

/** 主按钮样式：删除类危险实底 / 标高危红字红边 / 其余主色实底。 */
export type PrimaryStyle = 'danger-solid' | 'elevated-outline' | 'primary-solid';

export function primaryStyle(proposal: ProposalView): PrimaryStyle {
  if (proposal.risk === 'delete' || proposal.kind === 'delete') return 'danger-solid';
  if (proposal.elevated) return 'elevated-outline';
  return 'primary-solid';
}

/** 主样式 → 按钮类名（主按钮与确认弹窗确认按钮共用）。 */
const STYLE_CLASS: Record<PrimaryStyle, string> = {
  'danger-solid': 'bg-danger text-on-danger hover:opacity-90',
  'elevated-outline': 'border border-danger text-danger hover:bg-danger-soft',
  'primary-solid': 'bg-accent text-on-accent hover:opacity-90',
};

export function buttonStyleClass(style: PrimaryStyle): string {
  return STYLE_CLASS[style];
}

/** 标签色：标高危与删除类危险色，其余提醒色（完成/拒绝/取消按状态）。 */
export type StatusTone = 'warn' | 'danger' | 'accent' | 'success' | 'neutral';

export function proposalTone(proposal: ProposalView): StatusTone {
  switch (proposal.status) {
    case 'completed':
      return 'success';
    case 'failed':
      return 'danger';
    case 'executing':
      return 'accent';
    case 'rejected':
    case 'cancelled':
      return 'neutral';
    default:
      return proposal.elevated || proposal.risk === 'delete' ? 'danger' : 'warn';
  }
}

/** 失败类别 → 文案与下一步（02-ui §6.7 表，R11：类别取后端 failureKind 字段）。 */
export interface FailureCopy {
  message: string;
  actions: Array<'retry' | 'regenerate' | 'settings' | 'none'>;
  disablePrimary: boolean;
}

const FAILURE_COPY: Record<string, FailureCopy> = {
  engine_unavailable: {
    message: '服务或引擎暂时不可用',
    actions: ['retry'],
    disablePrimary: false,
  },
  validation_failed: {
    message: '执行前校验未通过',
    actions: ['regenerate'],
    disablePrimary: false,
  },
  target_changed: {
    message: '对象在此期间有变更，需要重新生成提案',
    actions: ['regenerate'],
    disablePrimary: true,
  },
  target_missing: {
    message: '对象不存在，需要重新生成提案',
    actions: ['regenerate'],
    disablePrimary: false,
  },
  snapshot_too_large: {
    message: '对象太大，无法在删除前保留快照；请缩小对象或手动导出后再试',
    actions: ['none'],
    disablePrimary: true,
  },
  capability_disabled: {
    message: '这项写能力未启用或需要重新确认',
    actions: ['settings', 'regenerate'],
    disablePrimary: true,
  },
  interrupted: {
    message: '服务重启时执行被中断，结果未确认；请先核对对象现状',
    actions: ['regenerate'],
    disablePrimary: true,
  },
  exec_timeout: {
    message: '执行超时，结果未确认；请先核对对象现状，不要直接重试',
    actions: ['regenerate'],
    disablePrimary: true,
  },
};

export function failureCopy(proposal: ProposalView): FailureCopy {
  const kind = proposal.failureKind ?? null;
  if (kind !== null && kind in FAILURE_COPY) return FAILURE_COPY[kind];
  const fallback = proposal.execResult?.message ?? '执行失败';
  return {
    message: fallback,
    actions: proposal.retryable ? ['retry'] : ['regenerate'],
    disablePrimary: false,
  };
}

/** 编号严格规则（m7）：正整数 1–12 位且不含前导零（与后端契约 {id} pattern 一致）。 */
const STRICT_NUMERIC_ID = /^[1-9][0-9]{0,11}$/;

function numericIdOf(id: string | null): string | null {
  return id !== null && STRICT_NUMERIC_ID.test(id) ? String(Number(id)) : null;
}

/** 对象类型 → 站内路由固定映射（T17-03：类型不在映射内不渲染「查看结果」；查找走自有键判定）。 */
const TARGET_TYPE_ROUTES: Record<string, (id: string | null) => string> = {
  resource: (id) => {
    const numeric = numericIdOf(id);
    return numeric !== null ? `/r/${numeric}` : '/rules';
  },
  aggregate: () => '/aggregates',
  subscription: (id) => {
    const numeric = numericIdOf(id);
    return numeric !== null ? `/subscriptions/${numeric}` : '/subscriptions';
  },
  monitor: () => '/monitor',
  // 批次 3（§14.3）：触发器提案「查看结果」在当前页打开详情抽屉。
  trigger: (id) => {
    const numeric = numericIdOf(id);
    return numeric !== null ? `/ai?trigger=${numeric}` : '/ai';
  },
  // Phase 3 批 3：产出提案「查看结果」当前页打开产出抽屉；空/非法 targetId 回退 /ai。
  output: (id) => {
    const numeric = numericIdOf(id);
    return numeric !== null ? `/ai?output=${numeric}` : '/ai';
  },
};

/** 返回站内 hash 路由；映射外类型返回 null（不渲染按钮）；原型键一律 null。 */
export function targetRoute(targetType: string, targetId: string | null): string | null {
  if (!Object.hasOwn(TARGET_TYPE_ROUTES, targetType)) return null;
  const build = TARGET_TYPE_ROUTES[targetType];
  return typeof build === 'function' ? `#${build(targetId)}` : null;
}

/** 「查看结果」落点：同页参数（trigger / output）或跨页站内路由；映射外 / 原型键返回 null。 */
export type ResultTarget =
  { kind: 'same'; key: 'trigger' | 'output'; id: number | null } | { kind: 'route'; route: string };

const SAME_PAGE_RESULT_KEYS: Readonly<Record<string, 'trigger' | 'output'>> = {
  trigger: 'trigger',
  output: 'output',
};

export function resultTarget(targetType: string, targetId: string | null): ResultTarget | null {
  if (Object.hasOwn(SAME_PAGE_RESULT_KEYS, targetType)) {
    const numeric = numericIdOf(targetId);
    return {
      kind: 'same',
      key: SAME_PAGE_RESULT_KEYS[targetType],
      id: numeric === null ? null : Number(numeric),
    };
  }
  const route = targetRoute(targetType, targetId);
  return route === null ? null : { kind: 'route', route };
}

/** 运行状态 → 标签色（文字取后端 statusLabel）。 */
export type RunStatusValue = 'running' | 'completed' | 'failed' | 'aborted' | 'budget_exceeded';

export function runStatusTone(status: RunStatusValue): StatusTone {
  switch (status) {
    case 'completed':
      return 'success';
    case 'failed':
      return 'danger';
    case 'budget_exceeded':
      return 'warn';
    case 'aborted':
      return 'neutral';
    default:
      return 'accent';
  }
}

/** 角色标签（U2）：点名「指定 · 角色名」，其余「自动 · 角色名」；空名兜底「已删除角色」。 */
export function agentLabel(agent: { name: string; reason: 'auto' | 'specified' }): string {
  const name = agent.name.trim() === '' ? '已删除角色' : agent.name;
  return agent.reason === 'specified' ? `指定 · ${name}` : `自动 · ${name}`;
}

/** 中断标记文案（02-ui §6.4；不写「你停止了」——运行视图不带回决定者）。 */
export function interruptedCopy(status: RunStatusValue): string {
  switch (status) {
    case 'aborted':
      return '运行停止，以上是停止前的内容';
    case 'budget_exceeded':
      return '到达上限，运行停止；以上是停止前的内容';
    case 'failed':
      return '运行失败；以上是出错前的内容';
    default:
      return '内容不完整';
  }
}

/** 「模型不支持工具调用」的判定（02-ui §14-2：运行视图无错误类别字段，按固定句式判断）。 */
export const UNSUPPORTED_TOOLS_ERROR = '所选模型不支持工具调用';

export function isUnsupportedToolsError(errorMessage: string | null): boolean {
  return errorMessage !== null && errorMessage.includes(UNSUPPORTED_TOOLS_ERROR);
}

/** 工具失败类别「能力未启用」判定（写能力未启用提示，P1）。 */
export function isCapabilityDisabledFailure(failure: string | null): boolean {
  if (failure === null) return false;
  return failure.includes('能力未启用') || failure.includes('不可分发');
}

/** 用时展示：不足一秒「不到 1 秒」。 */
export function formatDuration(seconds: number): string {
  if (seconds < 1) return '不到 1 秒';
  return `用时 ${Math.round(seconds)} 秒`;
}

/** 预算维度中文名（与设置页角色表单共用 `@/lib/ai-workbench-labels` 单一来源）。 */
export { BUDGET_DIMENSION_LABELS };

export interface BudgetExceededDimensionSpec {
  key: 'rounds' | 'toolCalls' | 'durationSeconds' | 'maxTokens';
  sourceKey: 'rounds' | 'toolCalls' | 'durationMs' | 'tokens';
  label: string;
  seconds: boolean;
}

/** 预算超限块四维规格（固定顺序；取数键与 `budgetUsage` 对齐，时长按秒显示）。 */
export const BUDGET_EXCEEDED_DIMENSIONS: readonly BudgetExceededDimensionSpec[] = Object.freeze([
  { key: 'rounds', sourceKey: 'rounds', label: BUDGET_DIMENSION_LABELS.rounds, seconds: false },
  {
    key: 'toolCalls',
    sourceKey: 'toolCalls',
    label: BUDGET_DIMENSION_LABELS.toolCalls,
    seconds: false,
  },
  {
    key: 'durationSeconds',
    sourceKey: 'durationMs',
    label: BUDGET_DIMENSION_LABELS.durationSeconds,
    seconds: true,
  },
  {
    key: 'maxTokens',
    sourceKey: 'tokens',
    label: BUDGET_DIMENSION_LABELS.maxTokens,
    seconds: false,
  },
]);

/** 超限行文案（02-ui §2.1.2 冻结；Token 两侧半角空格，时长以秒向上取整）。 */
export function budgetExceededLine(
  spec: BudgetExceededDimensionSpec,
  used: number,
  limit: number,
): string {
  const name = spec.key === 'maxTokens' ? ' Token ' : spec.label;
  const current = spec.seconds ? String(Math.ceil(used / 1000)) : String(used);
  const limitText = spec.seconds ? `${Math.ceil(limit / 1000)} 秒` : String(limit);
  return `到达${name}上限（${current} / ${limitText}）`;
}

/** 事件类型 → 播报文案（§5.3；工具调用不逐条播报）。 */
export function eventAnnouncement(
  type: string,
  data: Record<string, unknown>,
): { text: string; urgent: boolean } | null {
  switch (type) {
    case 'run.started':
      return { text: '运行开始', urgent: false };
    case 'clarification': {
      const candidates = Array.isArray(data.candidates) ? data.candidates.length : 0;
      return { text: `需要你从 ${candidates} 个候选里选择`, urgent: false };
    }
    case 'run.status': {
      const status = String(data.status ?? '');
      if (status === 'completed') {
        const seconds = typeof data.durationSeconds === 'number' ? data.durationSeconds : 0;
        return { text: `运行完成，${formatDuration(seconds)}`, urgent: false };
      }
      if (status === 'aborted') return { text: '运行停止', urgent: false };
      return { text: `运行失败：${String(data.error ?? '原因未知')}`, urgent: true };
    }
    case 'run.done': {
      const status = String(data.status ?? '');
      if (status === 'budget_exceeded') return { text: '到达上限，运行停止', urgent: true };
      return null; // 与 run.status 同批只播一次
    }
    case 'proposal.created':
      return {
        text: `生成提案 ${String(data.number ?? '')}：${String(data.title ?? '')}`,
        urgent: false,
      };
    default:
      return null;
  }
}

// ---- 批次 3（触发器段 / 运行视图 / 深链，02-ui §14.2 纯函数）----

/** 运行时间点（02-ui §14.2 formatRunTime：今天/昨天 + HH:mm，否则 MM/DD HH:mm，跨年带年）。 */
export function formatRunTime(ms: number | null | undefined, now = Date.now()): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const pad = (value: number): string => String(value).padStart(2, '0');
  const date = new Date(ms);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const today = new Date(now);
  const day = new Date(ms);
  const sameDay = (a: Date, b: Date): boolean =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(day, today)) return `今天 ${time}`;
  if (sameDay(day, yesterday)) return `昨天 ${time}`;
  if (day.getFullYear() === today.getFullYear()) {
    return `${pad(day.getMonth() + 1)}/${pad(day.getDate())} ${time}`;
  }
  return `${day.getFullYear()}/${pad(day.getMonth() + 1)}/${pad(day.getDate())} ${time}`;
}

export interface DeliverySummaryShape {
  total: number;
  failed: number;
  skipped: number;
}

/** 投递汇总文案（02-ui §6.3 第二行；无记录 → null 表示「未投递」由调用方渲染）。 */
export function deliverySummaryText(summary: DeliverySummaryShape | null | undefined): string {
  if (!summary || summary.total <= 0) return '未投递';
  let text = `推送至 ${summary.total} 个渠道`;
  if (summary.failed > 0) text += ` · ${summary.failed} 个失败`;
  if (summary.skipped > 0) text += ` · ${summary.skipped} 个跳过`;
  return text;
}

export interface NextFireTriggerLike {
  type: string;
  scheduleDescription?: string | null;
  schedule?: string | null;
  eventKey?: string | null;
  presetKey?: string | null;
}

/** 下次触发电文（02-ui §7.3：定时 → 可读时间；事件 → 等待事件；总开关关 → 提示）。 */
export function nextFireText(
  trigger: NextFireTriggerLike | null,
  schedulerEnabled: boolean,
): string {
  if (!trigger) return '';
  if (!schedulerEnabled) return '自动运行未开启';
  if (trigger.type === 'event') {
    return trigger.eventKey ? `等待事件「${trigger.eventKey}」` : '等待事件';
  }
  return trigger.scheduleDescription ?? trigger.schedule ?? '';
}

// ---- Phase 3 批 3（产出前端：展示映射与读数纯函数）----

/** 产出类型 → 徽标文字（看板 / 报表 / 复盘）。未知类型显示原键。 */
const OUTPUT_TYPE_BADGES: Readonly<Record<string, string>> = {
  widget: '看板',
  report: '报表',
  postmortem: '复盘',
};

/** 产出类型 → 抽屉标题前缀（看板组件 / 报表订阅 / 事故复盘）。未知类型显示原键。 */
const OUTPUT_TYPE_TITLES: Readonly<Record<string, string>> = {
  widget: '看板组件',
  report: '报表订阅',
  postmortem: '事故复盘',
};

const OUTPUT_METRIC_LABELS: Readonly<Record<string, string>> = {
  'traffic.requests': '访问请求数',
  'traffic.bytes': '流量字节数',
  'traffic.errors': '访问错误数',
  'ai.requests': 'AI 请求数',
  'ai.errors': 'AI 错误数',
  'ai.cost': 'AI 费用（估算）',
};

const OUTPUT_RANGE_LABELS: Readonly<Record<string, string>> = {
  '1h': '近 1 小时',
  '24h': '近 24 小时',
  '7d': '近 7 天',
  '30d': '近 30 天',
};

const OUTPUT_CHART_LABELS: Readonly<Record<string, string>> = {
  line: '折线图',
  bar: '柱状图',
  stat: '单值',
};

const OUTPUT_REPORT_KIND_LABELS: Readonly<Record<string, string>> = {
  traffic: '流量',
  subscription_status: '订阅状态',
  ai_cost: 'AI 费用',
  health: '体检',
  host: '主机',
};

const OUTPUT_REPORT_PERIOD_LABELS: Readonly<Record<string, string>> = {
  day: '日报',
  week: '周报',
  month: '月报',
};

/** 只读映射查找（自有键；未知键显示原键文本，不抛错）。 */
function labelOf(map: Readonly<Record<string, string>>, key: string): string {
  return Object.hasOwn(map, key) ? map[key] : key;
}

export function outputTypeBadge(type: string): string {
  return labelOf(OUTPUT_TYPE_BADGES, type);
}

export function outputTypeTitle(type: string): string {
  return labelOf(OUTPUT_TYPE_TITLES, type);
}

/** 受控指标键判定（U4：data-metric 只取受控键或序号，不把任意服务端字符串放进属性）。 */
export function isControlledMetricKey(key: string): boolean {
  return Object.hasOwn(OUTPUT_METRIC_LABELS, key);
}

export function metricLabel(key: string): string {
  return labelOf(OUTPUT_METRIC_LABELS, key);
}

/** 窗口中文名（缺失回退服务端默认 24h：近 24 小时）。 */
export function rangeLabel(range: string | null | undefined): string {
  if (typeof range !== 'string' || range === '') return OUTPUT_RANGE_LABELS['24h'];
  return labelOf(OUTPUT_RANGE_LABELS, range);
}

export function chartLabel(chart: string): string {
  return labelOf(OUTPUT_CHART_LABELS, chart);
}

export function reportKindLabel(kind: string): string {
  return labelOf(OUTPUT_REPORT_KIND_LABELS, kind);
}

export function periodLabel(period: string): string {
  return labelOf(OUTPUT_REPORT_PERIOD_LABELS, period);
}

/** 读数时间轴桶起点标签：粒度 ≤1 小时 → HH:mm；6 小时 → MM/DD HH:mm；1 天 → MM/DD。 */
export function readingsTickLabel(at: number, granularityMs: number): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const date = new Date(at);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const day = `${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
  if (granularityMs <= 60 * 60_000) return time;
  if (granularityMs <= 6 * 60 * 60_000) return `${day} ${time}`;
  return day;
}

/** 桶序列中缺数据（value:null）的时段数（不把 null 当 0）。 */
export function missingCount(points: ReadonlyArray<{ value: number | null }>): number {
  return points.filter((point) => point.value === null).length;
}

/** 秒级/毫秒时间戳 → YYYY/MM/DD HH:mm（本地时间；触发器详情与产出详情共用）。 */
export function formatDateTimeShort(ms: number): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const date = new Date(ms);
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
