/*
 * 服务状态变化通知（R-14/R-15）。
 *
 * 仅 pending→down、up→down 发离线；down→up 发恢复；pending→up 静默记录；
 * 同一状态不重复、两条通知至少间隔 60 秒，冷却期只更新状态/心跳，冷却结束
 * 若当前状态与最后一次已通知状态不同补发一条。正文只含名称/分组/类型/状态/
 * 本地时间/响应时间/错误类型枚举，不含目标、URL、IP、端口、header、token。
 */
import { dispatchEvent, listDeliveries, waitForNotificationsIdle } from '../../notifications.js';
import { updateNotifyState } from './store.js';

export const NOTIFY_COOLDOWN_MS = 60_000;
export const NOTIFY_EVENTS = Object.freeze({
  down: 'service_down',
  up: 'service_recovered',
});

const ERROR_LABELS = {
  dns: '域名解析失败',
  timeout: '请求超时',
  refused: '连接被拒绝',
  reset: '连接被重置',
  tls: 'TLS 握手失败',
  http_status: '状态码不符合期望',
  redirect: '重定向异常',
  blocked_target: '目标被安全策略阻止',
  invalid_target: '目标无效',
  unsupported: '环境不支持',
  unknown: '未知错误',
};
const TYPE_LABELS = { http: 'HTTP', tcp: 'TCP', ping: 'Ping' };

export function errorTypeLabel(type) {
  return ERROR_LABELS[type] || ERROR_LABELS.unknown;
}

function parseTime(value) {
  const time = Date.parse(String(value || ''));
  return Number.isFinite(time) ? time : null;
}

export function formatLocalTime(ms) {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

/** 判断本次心跳是否应触发通知：none / silent-up / down / recovered / compensate / cooldown。 */
export function decideNotification({
  prevStatus,
  nextStatus,
  lastNotifiedStatus,
  lastNotifiedAt,
  nowMs,
}) {
  if (nextStatus !== 'up' && nextStatus !== 'down') return 'none';
  if (!prevStatus || prevStatus === 'pending') {
    if (nextStatus === 'up') return 'silent-up';
    return lastNotifiedStatus === 'down' ? 'none' : 'down';
  }
  if (prevStatus === 'unsupported') return nextStatus === 'up' ? 'silent-up' : 'none';
  if (prevStatus === nextStatus) {
    if (!lastNotifiedStatus || lastNotifiedStatus === nextStatus) return 'none';
    const lastAt = parseTime(lastNotifiedAt);
    if (lastAt === null) return 'none';
    return nowMs - lastAt < NOTIFY_COOLDOWN_MS ? 'cooldown' : 'compensate';
  }
  if (lastNotifiedStatus === nextStatus) return 'none';
  const lastAt = parseTime(lastNotifiedAt);
  if (lastAt !== null && nowMs - lastAt < NOTIFY_COOLDOWN_MS) return 'cooldown';
  return nextStatus === 'up' ? 'recovered' : 'down';
}

export function buildNotificationMessage({ monitor, targetStatus, result, nowMs }) {
  const lines = [
    `服务：${monitor.name}`,
    `分组：${monitor.group_name || '未分组'}`,
    `类型：${TYPE_LABELS[monitor.type] || monitor.type}`,
    `状态：${targetStatus === 'down' ? '离线' : '恢复'}`,
    `时间：${formatLocalTime(nowMs)}`,
  ];
  if (targetStatus === 'up') {
    lines.push(`响应时间：${Number.isFinite(result?.responseMs) ? result.responseMs : '—'} ms`);
  } else {
    lines.push(`错误类型：${errorTypeLabel(result?.errorType)}`);
  }
  return lines.join('\n');
}

function dispatchStatusChange({ monitor, targetStatus, result, nowMs, deps }) {
  const kind = NOTIFY_EVENTS[targetStatus];
  const name = monitor.name;
  // 稳定 eventKey：只用于事件状态 upsert；60 秒冷却与 dedupeWindowMs:0 已负责去重，
  // 不把时间戳/代次拼进 key，避免 notification_event_state 随每次发送无界增长（C-07）。
  const payload = {
    eventType: kind,
    eventKey: `service-${monitor.id}-${targetStatus}`,
    objectName: name,
    title: targetStatus === 'down' ? `服务离线：${name}` : `服务恢复：${name}`,
    message: buildNotificationMessage({ monitor, targetStatus, result, nowMs }),
    minIntervalMinutes: 0,
    dedupeWindowMs: 0,
  };
  const outcome = (deps.dispatch || dispatchEvent)(payload);
  return { kind, queued: Number(outcome?.queued) || 0 };
}

function scheduleOutcomeCheck({ monitor, kind, sinceIso, deps }) {
  if (deps.skipOutcome) return;
  const check = refreshNotificationOutcome({
    monitorId: monitor.id,
    objectName: monitor.name,
    eventType: kind,
    sinceIso,
    deps,
  });
  void check.catch(() => {});
}

/** 投递结束后把最近一次通知结果回写到监控项（成功/失败/未发送），失败不改变状态。 */
export async function refreshNotificationOutcome({
  monitorId,
  objectName,
  eventType,
  sinceIso,
  deps = {},
}) {
  try {
    await (deps.waitIdle || waitForNotificationsIdle)(15_000);
    const items = (deps.listDeliveries || listDeliveries)({ limit: 100 }).items || [];
    const rows = items.filter(
      (item) =>
        item.objectName === objectName &&
        item.eventType === eventType &&
        String(item.createdAt || '') >= sinceIso,
    );
    if (rows.length === 0) return;
    if (rows.some((item) => item.result === 'failed')) {
      (deps.updateNotifyState || updateNotifyState)(monitorId, {
        lastNotifyResult: 'failed',
        lastNotifyDetail: '通知渠道投递失败（不影响监控状态）',
      });
      return;
    }
    if (rows.some((item) => item.result === 'success')) {
      (deps.updateNotifyState || updateNotifyState)(monitorId, {
        lastNotifyResult: 'success',
        lastNotifyDetail: '通知已发送',
      });
    }
  } catch {
    /* 结果回写失败只影响展示，不影响监控状态 */
  }
}

/**
 * 心跳落库后调用。monitor 为落库后的行（含 last_notified_*）。
 * 返回 { result: 'success'|'failed'|'skipped'|'none', detail }。
 */
export async function processStatusNotification({
  monitor,
  prevStatus,
  nextStatus,
  result,
  nowMs,
  deps = {},
}) {
  const update = deps.updateNotifyState || updateNotifyState;
  const lastNotifiedStatus = String(monitor.last_notified_status || '');
  const action = decideNotification({
    prevStatus,
    nextStatus,
    lastNotifiedStatus,
    lastNotifiedAt: monitor.last_notified_at,
    nowMs,
  });
  if (action === 'none') return { result: 'none', detail: '' };
  if (action === 'silent-up') {
    update(monitor.id, {
      lastNotifiedStatus: 'up',
      lastNotifyResult: 'none',
      lastNotifyDetail: '首次成功，未发送通知',
    });
    return { result: 'none', detail: '首次成功，未发送通知' };
  }
  if (action === 'cooldown') {
    update(monitor.id, { lastNotifyResult: 'skipped', lastNotifyDetail: '通知冷却中，稍后补发' });
    return { result: 'skipped', detail: '通知冷却中，稍后补发' };
  }
  if (!monitor.notify_enabled || !monitor.enabled) {
    update(monitor.id, { lastNotifyResult: 'skipped', lastNotifyDetail: '监控项通知已关闭' });
    return { result: 'skipped', detail: '监控项通知已关闭' };
  }
  const targetStatus = nextStatus === 'up' ? 'up' : 'down';
  const { kind, queued } = dispatchStatusChange({ monitor, targetStatus, result, nowMs, deps });
  if (queued > 0) {
    const at = new Date(nowMs).toISOString();
    update(monitor.id, {
      lastNotifiedStatus: targetStatus,
      lastNotifiedAt: at,
      lastNotifyResult: 'success',
      lastNotifyDetail: '已提交通知渠道',
    });
    scheduleOutcomeCheck({ monitor, kind, sinceIso: at, deps });
    return { result: 'success', detail: '已提交通知渠道' };
  }
  update(monitor.id, {
    lastNotifyResult: 'skipped',
    lastNotifyDetail: '没有启用且订阅服务通知的渠道',
  });
  return { result: 'skipped', detail: '没有启用且订阅服务通知的渠道' };
}
