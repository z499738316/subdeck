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

export const EXPORT_ROW_LIMIT = 20_000;

export const BUDGET_HEADERS = [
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

export const CHANNEL_HEADERS = [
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

export const BUDGET_STATUS_TEXT = {
  ok: '正常',
  warn: '接近上限',
  limit: '已超限',
  paused: '已暂停',
};

export const HARD_ACTION_TEXT = {
  reject: '超限拒绝',
  warn: '超限仅告警',
};

export const PREDICTION_STATUS_TEXT = {
  unavailable: '预测不可用',
  exhausted: '已耗尽',
  none: '无适用限额',
  zero: '暂无用量',
  ok: '正常',
};

const COST_STATUS_TEXT = {
  configured: '已配置',
  partial: '部分未知',
  error: '未知',
  unconfigured: '未配置',
};

const BILLING_MODE_TEXT = {
  usage: '按用量',
  per_request: '按请求',
  per_unit: '按单位',
  expression: '表达式',
};

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** 北京时间 `YYYY-MM-DD HH:mm`；空值/非法值留空。 */
export function beijingMinute(value) {
  if (!value) return '';
  const ms = typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms + BEIJING_OFFSET_MS);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(
    date.getUTCDate(),
  )} ${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;
}

function predictionColumns(prediction) {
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

function budgetRow(item) {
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
    BUDGET_STATUS_TEXT[item.status] || item.status || '',
    HARD_ACTION_TEXT[item.hardAction] || item.hardAction || '',
    String(item.softPercent),
    item.lastAlertAt ? beijingMinute(item.lastAlertAt) : '',
    ...predictionColumns(prediction),
  ];
}

function channelRatio(channel) {
  if (!channel.requests) return 0;
  return (channel.streamRequests / channel.requests) * 100;
}

function channelRow(channel) {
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

function limitRows(rows, headers) {
  const truncated = rows.length > EXPORT_ROW_LIMIT;
  return {
    headers,
    rows: truncated ? rows.slice(0, EXPORT_ROW_LIMIT) : rows,
    truncated,
  };
}

export function buildBudgetExport(items) {
  return limitRows((items || []).map(budgetRow), BUDGET_HEADERS);
}

/** 选择渠道·模型时只导出该组；未选择导出全部（不受页面前 12 组限制）。 */
export function buildChannelsExport(channels, { channel = '', model = '' } = {}) {
  const filtered =
    channel || model
      ? (channels || []).filter(
          (row) => (!channel || row.channel === channel) && (!model || row.model === model),
        )
      : channels || [];
  return limitRows(filtered.map(channelRow), CHANNEL_HEADERS);
}

/** 按行流式产出：BOM + 表头 + 每行 CRLF；不拼接整份字符串、不落临时文件。 */
export async function* csvChunks({ headers, rows }) {
  yield `${CSV_BOM}${csvLine(headers)}\r\n`;
  for (const row of rows) {
    yield `${csvLine(row)}\r\n`;
  }
}

/** 文件名只用枚举 + 服务器 UTC 时间戳；ASCII、无空格。 */
export function exportFilename(section, params = {}, now = new Date()) {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  if (section === 'budget') {
    const scope = params.scope === 'model' ? 'model' : 'aggregate';
    const period = params.period === 'month' ? 'month' : 'day';
    return `subdeck-ai-budget-${scope}-${period}-${stamp}.csv`;
  }
  const range = ['7d', '30d'].includes(params.range) ? params.range : '24h';
  return `subdeck-ai-channels-${range}-${stamp}.csv`;
}

export { csvCell };
