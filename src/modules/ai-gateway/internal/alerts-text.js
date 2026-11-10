import {
  AI_GATEWAY_ERROR_CATEGORY_ORDER,
  AI_GATEWAY_ERROR_EVENT,
  ALERT_NAME_MAX,
  ALERT_TITLE_MAX,
  ALERT_UUID_RE,
} from './alerts-constants.js';

const CATEGORY_LABELS = {
  stream_error: '流式中途错误',
  upstream_rate_limited: '上游限流 429',
  upstream_rejected: '上游拒绝请求 400/422',
  upstream_auth: '上游认证/接口地址错误',
  upstream_unavailable: '上游不可用/超时',
  gateway_error: '网关内部/配置错误',
};

const CONTROL_AND_LINE_SEPARATOR_RE = /[\p{Cc}\p{Zl}\p{Zp}]/gu;

/** 去掉控制字符/行分隔符，换行与连续空白压成一个空格，按字符截断。 */
export function sanitizeAiGatewayAlertName(value, max = ALERT_NAME_MAX) {
  const text = String(value ?? '')
    .replace(CONTROL_AND_LINE_SEPARATOR_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

export function displayName(value, max = ALERT_NAME_MAX) {
  return sanitizeAiGatewayAlertName(value, max);
}

function buildTitle(aggregateName, modelName) {
  const prefix = 'AI 网关批量报错：';
  const sep = ' / ';
  const available = ALERT_TITLE_MAX - prefix.length - sep.length - aggregateName.length;
  let safeModel = modelName;
  if (safeModel.length > available) {
    safeModel =
      available > 1
        ? `${safeModel.slice(0, available - 1)}…`
        : safeModel.slice(0, Math.max(0, available));
  }
  return `${prefix}${aggregateName}${sep}${safeModel}`.slice(0, ALERT_TITLE_MAX);
}

function formatCategories(categories, rest) {
  const parts = categories.map(([key, count]) => `${CATEGORY_LABELS[key] || '其他'} ${count} 次`);
  if (rest > 0) parts.push(`其他 ${rest} 次`);
  return parts.length ? parts.join('、') : '未知';
}

function formatRecentStatus(last) {
  if (!last) return '最近状态：未知';
  if (last.streamError) return '最近状态：HTTP 200（流式中途错误）';
  const client = Number(last.clientStatus) || 0;
  const upstream = Number(last.upstreamStatus) || 0;
  if (upstream > 0) return `最近状态：HTTP ${client}（上游 ${upstream}）`;
  return `最近状态：HTTP ${client}（未取得上游状态码）`;
}

/**
 * 构造一条聚合通知（导出便于单测脱敏/截断）。入参只接受服务端采集的安全
 * 字段：聚合名、模型名、计数、类别计数与最近一次失败的数字状态。
 */
export function buildAiGatewayAlertNotification({
  aggregateName = '',
  model = '',
  count = 0,
  categories = [],
  rest = 0,
  last = null,
} = {}) {
  const agg = displayName(aggregateName) || '未命名聚合';
  const modelName = displayName(model) || '未知模型';
  const title = buildTitle(agg, modelName);
  const objectName = `${agg} / ${modelName}`;
  const lines = [
    `聚合：${agg}`,
    `模型：${modelName}`,
    '统计窗口：最近 10 分钟',
    `失败次数：${Math.max(0, Number(count) || 0)} 次（按客户端请求计，故障转移与重试不重复计）`,
    `错误类别：${formatCategories(categories, rest)}`,
    formatRecentStatus(last),
  ];
  if (last && ALERT_UUID_RE.test(String(last.requestId || ''))) {
    lines.push(`最近请求 ID：${last.requestId}`);
  }
  lines.push('请到「统计与日志 → 访问日志」筛 AI 查看详情；本通知不含请求内容。');
  return {
    eventType: AI_GATEWAY_ERROR_EVENT,
    objectName,
    title,
    message: lines.join('\n').slice(0, 1000),
  };
}

export { AI_GATEWAY_ERROR_CATEGORY_ORDER };
