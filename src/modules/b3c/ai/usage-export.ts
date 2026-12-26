/*
 * AI 用量 CSV 导出（4.11.0）：两张聚合报表的行集合、列序与流式分块。
 * 所有文本走 shared/csv.js 的同一 cell()（BOM/CRLF/引号/公式前缀）；
 * 查询与筛选在路由/服务层完成，本模块只做纯格式化，不访问 DB。
 */
import {
  CSV_BOM,
  csvAmount,
  csvCell,
  csvLine,
  csvNumber,
  csvPercent,
} from '../../../shared/csv.js';
import { isAiUsageScope } from '../../../shared/ai/usage-scopes.js';

export const EXPORT_ROW_LIMIT = 20_000;

export const BUDGET_HEADERS: ReadonlyArray<string> = [
  '作用域',
  '名称',
  '周期',
  '周期键',
  '周期重置时间',
  'Token 限额',
  '费用限额',
  'Token 输入',
  'Token 输出',
  'Token 合计',
  '费用已用',
  '费用未知次数',
  '请求数',
  '计费请求数',
  '字符',
  '音频秒',
  '图片',
  '视频秒',
  '估算请求数',
  '使用率%',
  '状态',
  '硬限额动作',
  '软阈值%',
  '最近告警时间',
  '预测期末 Token',
  '预测期末费用',
  '预测使用率%',
  '预计达到限额时间',
  '预测状态',
];

export const CHANNEL_HEADERS: ReadonlyArray<string> = [
  '渠道',
  '模型',
  '模型类型',
  '请求数',
  '计费请求数',
  '输入 Token（计费）',
  '输入 Token（总）',
  '输出 Token',
  '缓存读 Token',
  '缓存写 Token',
  '费用',
  '费用状态',
  '费用下限',
  '失败数',
  '平均首字 ms',
  '流式请求数',
  '流式占比%',
  '计费方式',
];

export const KEY_USAGE_HEADERS: ReadonlyArray<string> = [
  '聚合ID',
  '聚合名称',
  '密钥ID',
  '密钥名称',
  '密钥掩码',
  '密钥状态',
  '请求数',
  '计费请求数',
  '失败数',
  '输入 Token',
  '输出 Token',
  '缓存读 Token',
  '缓存写 Token',
  '字符',
  '音频秒',
  '图片',
  '视频秒',
  '估算请求数',
  '费用',
  '费用未知次数',
  '费用状态',
];

export const KEY_BUDGET_PREFIX_HEADERS: ReadonlyArray<string> = [
  '聚合ID',
  '聚合名称',
  '密钥ID',
  '密钥名称',
  '密钥掩码',
];

/**
 * 工作台范围导出列（批次 4，01 §4.3）：与页面同口径——角色名 + 输入/输出 Token + 请求数；
 * 费用列每行留空，列头注明「未定价」（沿用全局三键配置，无定价行，费用不按 0 元出数）。
 */
export const WORKBENCH_HEADERS: ReadonlyArray<string> = [
  '作用域',
  '名称',
  '周期',
  '周期键',
  '周期重置时间',
  'Token 输入',
  'Token 输出',
  '请求数',
  '费用（未定价）',
];

export const KEY_BUDGET_HEADERS: ReadonlyArray<string> = [
  ...KEY_BUDGET_PREFIX_HEADERS,
  ...BUDGET_HEADERS.slice(2),
];

export const BUDGET_STATUS_TEXT: Readonly<Record<string, string>> = {
  ok: '正常',
  warn: '接近上限',
  limit: '已超限',
  paused: '已暂停',
};

export const HARD_ACTION_TEXT: Readonly<Record<string, string>> = {
  reject: '超限拒绝',
  warn: '超限仅告警',
};

export const PREDICTION_STATUS_TEXT: Readonly<Record<string, string>> = {
  unavailable: '预测不可用',
  exhausted: '已耗尽',
  none: '无适用限额',
  zero: '暂无用量',
  ok: '正常',
};

const COST_STATUS_TEXT: Readonly<Record<string, string>> = {
  configured: '已配置',
  partial: '部分未知',
  error: '未知',
  unconfigured: '未配置',
};

const BILLING_MODE_TEXT: Readonly<Record<string, string>> = {
  usage: '按用量',
  per_request: '按请求',
  per_unit: '按单位',
  expression: '表达式',
};

const KEY_STATUS_TEXT: Readonly<Record<string, string>> = {
  enabled: '启用',
  disabled: '停用',
  deleted: '已删除',
  unattributed: '未归属',
};

const KEY_COST_STATUS_TEXT: Readonly<Record<string, string>> = {
  known: '金额完整',
  partial: '部分估算',
  unknown: '费用未知',
  none: '未计费',
};

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 预测列输入（预算报表行内 prediction，字段只读；报表预测必带 status）。 */
type PredictionLike = {
  projectedTokens?: unknown;
  projectedCost?: unknown;
  percent?: unknown;
  limitAt?: unknown;
  status: string;
} | null;

/** 预算报表行（GET/导出共用的只读投影；status/hardAction 对 workbench 行缺省）。 */
export type BudgetExportItem = {
  scope?: unknown;
  name?: unknown;
  period?: unknown;
  periodKey?: unknown;
  resetAt?: unknown;
  limits?: { tokens?: unknown; cost?: unknown } | null;
  prediction?: PredictionLike;
  tokensIn?: unknown;
  tokensOut?: unknown;
  tokens?: unknown;
  cost?: unknown;
  costUnknown?: unknown;
  requests?: unknown;
  billableRequests?: unknown;
  characters?: unknown;
  audioSeconds?: unknown;
  images?: unknown;
  videoSeconds?: unknown;
  estimatedRequests?: unknown;
  percent?: unknown;
  status?: string;
  hardAction?: string;
  softPercent?: unknown;
  lastAlertAt?: unknown;
  aggregateId?: unknown;
  aggregateName?: unknown;
  keyId?: unknown;
  keyName?: unknown;
  keyMask?: unknown;
};

/** 按访问密钥用量行（只读投影）。 */
export type KeyUsageExportItem = {
  aggregateId?: unknown;
  aggregateName?: unknown;
  keyId?: unknown;
  keyName?: unknown;
  keyMask?: unknown;
  keyStatus?: unknown;
  requests?: unknown;
  billableRequests?: unknown;
  failures?: unknown;
  inputTokens?: unknown;
  outputTokens?: unknown;
  cacheReadTokens?: unknown;
  cacheWriteTokens?: unknown;
  characters?: unknown;
  audioSeconds?: unknown;
  images?: unknown;
  videoSeconds?: unknown;
  estimatedRequests?: unknown;
  cost?: unknown;
  costUnknown?: unknown;
  costStatus?: unknown;
};

/** 渠道报表行（只读投影）。 */
export type ChannelExportItem = {
  channel?: unknown;
  model?: unknown;
  modelType?: unknown;
  requests?: number | null;
  billableRequests?: unknown;
  billableInputTokens?: unknown;
  inputTokens?: unknown;
  outputTokens?: unknown;
  cacheReadTokens?: unknown;
  cacheWriteTokens?: unknown;
  estimatedCost?: unknown;
  costStatus: string;
  costPartial?: unknown;
  errors?: unknown;
  avgFirstByteMs?: unknown;
  streamRequests: number;
  billingMode: string;
};

function pad2(value: unknown): string {
  return String(value).padStart(2, '0');
}

/** 北京时间 `YYYY-MM-DD HH:mm`；空值/非法值留空。 */
export function beijingMinute(value: unknown): string {
  if (!value) return '';
  const ms = typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms + BEIJING_OFFSET_MS);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(
    date.getUTCDate(),
  )} ${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;
}

function predictionColumns(prediction: PredictionLike | undefined): unknown[] {
  if (!prediction || typeof prediction !== 'object') {
    return ['', '', '', '', ''];
  }
  return [
    prediction.projectedTokens === null ? '' : csvNumber(prediction.projectedTokens),
    prediction.projectedCost === null ? '' : csvAmount(prediction.projectedCost),
    prediction.percent === null ? '' : csvPercent(prediction.percent),
    prediction.limitAt ? beijingMinute(prediction.limitAt) : '',
    PREDICTION_STATUS_TEXT[prediction.status] || prediction.status || '',
  ];
}

function budgetRow(item: BudgetExportItem): unknown[] {
  const limits = item.limits || {};
  const prediction = item.prediction;
  return [
    item.scope === 'model' ? '模型' : '聚合',
    item.name,
    item.period === 'month' ? '月' : '日',
    item.periodKey,
    beijingMinute(item.resetAt),
    limits.tokens === null || limits.tokens === undefined ? '' : String(limits.tokens),
    limits.cost === null || limits.cost === undefined ? '' : csvAmount(limits.cost),
    item.tokensIn,
    item.tokensOut,
    item.tokens,
    csvAmount(item.cost),
    item.costUnknown,
    item.requests,
    item.billableRequests,
    item.characters,
    csvNumber(item.audioSeconds),
    item.images,
    csvNumber(item.videoSeconds),
    item.estimatedRequests,
    item.percent === null ? '' : csvPercent(item.percent),
    BUDGET_STATUS_TEXT[item.status ?? ''] || item.status || '',
    HARD_ACTION_TEXT[item.hardAction ?? ''] || item.hardAction || '',
    String(item.softPercent),
    item.lastAlertAt ? beijingMinute(item.lastAlertAt) : '',
    ...predictionColumns(prediction),
  ];
}

function channelRatio(channel: ChannelExportItem): number {
  if (!channel.requests) return 0;
  return (channel.streamRequests / channel.requests) * 100;
}

function channelRow(channel: ChannelExportItem): unknown[] {
  return [
    channel.channel,
    channel.model,
    channel.modelType,
    channel.requests,
    channel.billableRequests,
    channel.billableInputTokens,
    channel.inputTokens,
    channel.outputTokens,
    channel.cacheReadTokens,
    channel.cacheWriteTokens,
    channel.estimatedCost === null || channel.estimatedCost === undefined
      ? ''
      : csvAmount(channel.estimatedCost),
    COST_STATUS_TEXT[channel.costStatus] || channel.costStatus || '',
    channel.costPartial ? '是' : '否',
    channel.errors,
    channel.avgFirstByteMs,
    channel.streamRequests,
    csvPercent(channelRatio(channel)),
    BILLING_MODE_TEXT[channel.billingMode] || channel.billingMode || '—',
  ];
}

function limitRows(
  rows: unknown[][],
  headers: ReadonlyArray<string>,
): { headers: ReadonlyArray<string>; rows: unknown[][]; truncated: boolean } {
  const truncated = rows.length > EXPORT_ROW_LIMIT;
  return {
    headers,
    rows: truncated ? rows.slice(0, EXPORT_ROW_LIMIT) : rows,
    truncated,
  };
}

export function buildBudgetExport(items?: BudgetExportItem[] | null) {
  return limitRows((items || []).map(budgetRow), BUDGET_HEADERS);
}

function emptyIfNull(value: unknown): unknown {
  return value === null || value === undefined ? '' : value;
}

function keyUsageRow(item: KeyUsageExportItem): unknown[] {
  return [
    emptyIfNull(item.aggregateId),
    item.aggregateName ?? '',
    emptyIfNull(item.keyId),
    item.keyName ?? '',
    item.keyMask ?? '',
    KEY_STATUS_TEXT[String(item.keyStatus ?? '')] ?? item.keyStatus ?? '',
    item.requests,
    item.billableRequests,
    item.failures,
    item.inputTokens,
    item.outputTokens,
    item.cacheReadTokens,
    item.cacheWriteTokens,
    item.characters,
    csvNumber(item.audioSeconds),
    item.images,
    csvNumber(item.videoSeconds),
    item.estimatedRequests,
    csvAmount(item.cost),
    item.costUnknown,
    KEY_COST_STATUS_TEXT[String(item.costStatus ?? '')] ?? item.costStatus ?? '',
  ];
}

function keyBudgetRow(item: BudgetExportItem): unknown[] {
  return [
    emptyIfNull(item.aggregateId),
    item.aggregateName ?? '',
    emptyIfNull(item.keyId),
    item.keyName ?? '',
    item.keyMask ?? '',
    ...budgetRow(item).slice(2),
  ];
}

export function buildKeysExport(items?: KeyUsageExportItem[] | null) {
  return limitRows((items || []).map(keyUsageRow), KEY_USAGE_HEADERS);
}

/** 工作台导出行输入（usage.ts workbench 行的只读子集）。 */
export type WorkbenchExportItem = {
  name?: unknown;
  period?: unknown;
  periodKey?: unknown;
  resetAt?: unknown;
  inputTokens?: unknown;
  outputTokens?: unknown;
  requests?: unknown;
};

/** 工作台行：费用列恒空（列头已注明未定价），不带预算/密钥/聚合列。 */
function workbenchRow(item: WorkbenchExportItem): unknown[] {
  return [
    '工作台',
    item.name ?? '',
    item.period === 'month' ? '月' : '日',
    item.periodKey ?? '',
    beijingMinute(item.resetAt),
    emptyIfNull(item.inputTokens),
    emptyIfNull(item.outputTokens),
    emptyIfNull(item.requests),
    '',
  ];
}

/** 工作台范围导出（批次 4）：行集合与列序同 WORKBENCH_HEADERS。 */
export function buildWorkbenchExport(items?: WorkbenchExportItem[] | null) {
  return limitRows((items || []).map(workbenchRow), WORKBENCH_HEADERS);
}

export function buildKeyBudgetExport(items?: BudgetExportItem[] | null) {
  return limitRows((items || []).map(keyBudgetRow), KEY_BUDGET_HEADERS);
}

/** 选择渠道·模型时只导出该组；未选择导出全部（不受页面前 12 组限制）。 */
export function buildChannelsExport(
  channels?: ChannelExportItem[] | null,
  { channel = '', model = '' }: { channel?: string; model?: string } = {},
) {
  const filtered =
    channel || model
      ? (channels || []).filter(
          (row) => (!channel || row.channel === channel) && (!model || row.model === model),
        )
      : channels || [];
  return limitRows(filtered.map(channelRow), CHANNEL_HEADERS);
}

/** 按行流式产出：BOM + 表头 + 每行 CRLF；不拼接整份字符串、不落临时文件。 */
export async function* csvChunks({
  headers,
  rows,
}: {
  headers: ReadonlyArray<unknown>;
  rows: Iterable<unknown[]>;
}) {
  yield `${CSV_BOM}${csvLine(headers)}\r\n`;
  for (const row of rows) {
    yield `${csvLine(row)}\r\n`;
  }
}

/** 文件名只用枚举 + 服务器 UTC 时间戳；ASCII、无空格。 */
export function exportFilename(
  section: string,
  params: { scope?: unknown; period?: unknown; range?: string } = {},
  now: Date = new Date(),
): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  if (section === 'budget') {
    // scope 由路由白名单（AI_USAGE_SCOPES）先行校验；这里只按枚举命名，未知值按
    // aggregate 兜底仅发生在直接调用本函数且未传 scope 时（路由层不会出现）。
    const scope = isAiUsageScope(params.scope) ? params.scope : 'aggregate';
    const period = params.period === 'month' ? 'month' : 'day';
    return `subdeck-ai-budget-${scope}-${period}-${stamp}.csv`;
  }
  const range =
    typeof params.range === 'string' && ['7d', '30d'].includes(params.range) ? params.range : '24h';
  if (section === 'keys') {
    return `subdeck-ai-keys-${range}-${stamp}.csv`;
  }
  return `subdeck-ai-channels-${range}-${stamp}.csv`;
}

export { csvCell };
