import { dispatchEvent } from '../../notifications.js';
import {
  AI_GATEWAY_ERROR_CATEGORY_ORDER,
  AI_GATEWAY_ERROR_COOLDOWN_MINUTES,
  AI_GATEWAY_ERROR_EVENT,
  AI_GATEWAY_ERROR_THRESHOLD,
  AI_GATEWAY_ERROR_WINDOW_MS,
  ALERT_MODEL_KEY_MAX,
  ALERT_UUID_RE,
  PRODUCTION_LIMITS,
} from './internal/alerts-constants.js';
import {
  buildAiGatewayAlertNotification,
  displayName,
  sanitizeAiGatewayAlertName,
} from './internal/alerts-text.js';
import { createLogger } from '../../infra/logger.js';

// 计数/派发失败只记聚合 id 与去 URL、截断的错误摘要，不记请求内容；logger 可注入（测试用）。
const scoped = (logger) => logger.child({ module: 'ai-gateway-alert' });
const alertLogger = scoped(createLogger());

/*
 * AI 网关批量报错通知（D7，1.27.0）
 *
 * 只做一件事：把「一次最终失败的客户端请求」按「聚合 ID + 客户端请求 model」
 * 计入内存滑动窗口，窗口内达到阈值后经通知底座派发一条聚合告警。
 *
 * 设计约束：
 * - 只在请求结束、响应已写出之后调用；本模块的任何异常都被吸收，绝不影响
 *   AI 请求结果、故障转移、冷却、计费或统计口径；
 * - 成功请求不清零，失败只随 10 分钟窗口滑出而减少；
 * - 计数只在内存，进程重启后清空；30 分钟事件级冷却复用通知底座的
 *   notification_event_state（显式传 30 分钟，不使用默认 24 小时）；
 * - 通知正文只由固定模板、枚举类别、数字状态码、聚合名/模型名和网关生成的
 *   UUID 请求 ID 组成，不拼接异常 message/detail、上游响应、URL 或请求内容；
 * - 分组与单组记录都有上限，随机模型名/高频失败不会让内存无界增长。
 */

let limits = { ...PRODUCTION_LIMITS };
let clock = () => Date.now();
let groups = new Map();
let recordsSinceSweep = 0;

/**
 * 仅测试使用：压缩窗口/阈值/冷却并注入时钟。生产代码从不调用，请求参数也
 * 无法影响这些值。
 */
export function configureAiGatewayAlertsForTest(next = {}) {
  for (const key of [
    'windowMs',
    'threshold',
    'cooldownMinutes',
    'maxGroups',
    'maxFailuresPerGroup',
    'maxGroupIdleMs',
  ]) {
    const value = Number(next[key]);
    if (Number.isFinite(value) && value > 0) limits[key] = value;
  }
  if (typeof next.now === 'function') clock = next.now;
}

/** 仅测试使用：恢复生产常量并清空内存计数。 */
export function resetAiGatewayAlertsForTest() {
  limits = { ...PRODUCTION_LIMITS };
  clock = () => Date.now();
  groups = new Map();
  recordsSinceSweep = 0;
}

/** 用于测试断言当前内存状态规模。 */
export function aiGatewayAlertStateSize() {
  return groups.size;
}

/**
 * 返回类别 key；不应计入时返回空字符串。
 * errorType 与访问日志 detail.error.type 一致：
 * upstream_error / http_error / internal_error → upstream / http / internal。
 */
export function categorizeAiGatewayFailure({
  errorType = '',
  clientStatus = 0,
  upstreamStatus = 0,
  streamError = false,
} = {}) {
  const client = Number(clientStatus) || 0;
  const upstream = Number(upstreamStatus) || 0;
  if (streamError) return 'stream_error';
  // 客户端主动断开（499）与拿不到状态码的请求不计入。
  if (client === 499 || client === 0) return '';
  if (upstream === 400 || upstream === 422) return 'upstream_rejected';
  if (upstream === 401 || upstream === 403 || upstream === 404) return 'upstream_auth';
  if (upstream === 429 || client === 429) return 'upstream_rate_limited';
  if ((upstream >= 500 && upstream <= 599) || upstream === 408 || upstream === 504) {
    return 'upstream_unavailable';
  }
  if (client >= 500) {
    return errorType === 'upstream' ? 'upstream_unavailable' : 'gateway_error';
  }
  // 本地 4xx（401/403/404/405/413 等）与校验 400 不计入。
  return '';
}

function normalizeModelKey(model) {
  return String(model ?? '')
    .trim()
    .slice(0, ALERT_MODEL_KEY_MAX);
}

function groupKey(aggregateId, modelKey) {
  return `${aggregateId}\u0000${modelKey}`;
}

function pruneFailures(group, now) {
  const cutoff = now - limits.windowMs;
  let drop = 0;
  while (drop < group.failures.length && group.failures[drop].at <= cutoff) drop += 1;
  if (drop) group.failures.splice(0, drop);
}

function enforceGroupLimit() {
  while (groups.size > limits.maxGroups) {
    const oldest = groups.keys().next().value;
    if (oldest === undefined) break;
    groups.delete(oldest);
  }
}

function sweepGroups(now) {
  for (const [key, group] of groups) {
    pruneFailures(group, now);
    if (!group.failures.length || now - group.lastTouched >= limits.maxGroupIdleMs) {
      groups.delete(key);
    }
  }
}

function summarize(group) {
  const counts = new Map();
  for (const failure of group.failures) {
    counts.set(failure.category, (counts.get(failure.category) || 0) + 1);
  }
  const order = AI_GATEWAY_ERROR_CATEGORY_ORDER;
  const sorted = [...counts.entries()].sort((a, b) => {
    const diff = b[1] - a[1];
    if (diff) return diff;
    return order.indexOf(a[0]) - order.indexOf(b[0]);
  });
  const categories = sorted.slice(0, 3);
  const rest = sorted.slice(3).reduce((sum, [, count]) => sum + count, 0);
  return {
    count: group.failures.length,
    categories,
    rest,
    last: group.failures[group.failures.length - 1] || null,
  };
}

function emptyFailureResult(category = '') {
  return { counted: false, category, count: 0, queued: 0, dispatched: false };
}

function rememberFailure({
  aggregateId,
  aggregateName,
  model,
  requestId,
  category,
  clientStatus,
  upstreamStatus,
  streamError,
}) {
  const id = Number(aggregateId);
  if (!Number.isInteger(id) || id <= 0) return null;

  const now = Number(clock()) || Date.now();
  const key = groupKey(id, normalizeModelKey(model));
  let group = groups.get(key);
  if (group) {
    // Map 迭代顺序即 LRU 顺序：命中后移到末尾。
    groups.delete(key);
    groups.set(key, group);
  } else {
    group = { aggregateId: id, aggregateName: '', model: '', failures: [], lastTouched: now };
    groups.set(key, group);
  }
  group.aggregateName = displayName(aggregateName) || '未命名聚合';
  group.model = displayName(model) || '未知模型';
  group.lastTouched = now;
  group.failures.push({
    at: now,
    category,
    clientStatus: Number(clientStatus) || 0,
    upstreamStatus: Number(upstreamStatus) || 0,
    streamError: Boolean(streamError),
    requestId: ALERT_UUID_RE.test(String(requestId || '')) ? String(requestId) : '',
  });
  pruneFailures(group, now);
  if (group.failures.length > limits.maxFailuresPerGroup) {
    group.failures.splice(0, group.failures.length - limits.maxFailuresPerGroup);
  }
  enforceGroupLimit();
  recordsSinceSweep += 1;
  if (recordsSinceSweep >= 64) {
    recordsSinceSweep = 0;
    sweepGroups(now);
  }
  return { key, group };
}

function alertIfThreshold(group, key, category) {
  const summary = summarize(group);
  if (summary.count < limits.threshold) {
    return {
      counted: true,
      category,
      count: summary.count,
      queued: 0,
      dispatched: false,
    };
  }

  const notification = buildAiGatewayAlertNotification({
    aggregateName: group.aggregateName,
    model: group.model,
    ...summary,
  });
  const result = dispatchEvent({
    eventType: AI_GATEWAY_ERROR_EVENT,
    eventKey: key,
    objectName: notification.objectName,
    title: notification.title,
    message: notification.message,
    // 显式 30 分钟：不复用来源同步等事件的默认 24 小时。
    minIntervalMinutes: limits.cooldownMinutes,
  });
  return {
    counted: true,
    category,
    count: summary.count,
    queued: Number(result?.queued) || 0,
    dispatched: Boolean(result?.queued),
  };
}

/**
 * 记录一次最终失败。返回 { counted, category, count, queued, dispatched }，
 * 供测试断言；任何异常都被吸收，不向调用方抛出。
 *
 * 调用方必须在响应写出之后调用，且一次客户端请求只调用一次（server.js 用
 * 每个请求的 one-shot 标记保证），故障转移/重试不会重复计数。
 */
export function recordAiGatewayFailure(
  {
    aggregateId,
    aggregateName = '',
    model = '',
    requestId = '',
    clientStatus = 0,
    upstreamStatus = 0,
    errorType = '',
    streamError = false,
  } = {},
  { logger = alertLogger } = {},
) {
  try {
    const category = categorizeAiGatewayFailure({
      errorType,
      clientStatus,
      upstreamStatus,
      streamError,
    });
    if (!category) return emptyFailureResult();

    const recorded = rememberFailure({
      aggregateId,
      aggregateName,
      model,
      requestId,
      category,
      clientStatus,
      upstreamStatus,
      streamError,
    });
    if (!recorded) return emptyFailureResult(category);
    return alertIfThreshold(recorded.group, recorded.key, category);
  } catch (err) {
    // 通知计数/派发绝不能影响 AI 请求；日志只记错误消息，不记请求内容。
    try {
      scoped(logger).warn('计数或派发失败', {
        aggregateId: Number(aggregateId) || 0,
        error: String(err?.message ?? err)
          .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]')
          .slice(0, 200),
      });
    } catch {
      /* ignore */
    }
    return emptyFailureResult();
  }
}

export {
  AI_GATEWAY_ERROR_CATEGORY_ORDER,
  AI_GATEWAY_ERROR_COOLDOWN_MINUTES,
  AI_GATEWAY_ERROR_EVENT,
  AI_GATEWAY_ERROR_THRESHOLD,
  AI_GATEWAY_ERROR_WINDOW_MS,
  buildAiGatewayAlertNotification,
  sanitizeAiGatewayAlertName,
};
