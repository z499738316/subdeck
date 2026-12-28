/*
 * B6a 服务状态变化通知（纯逻辑，不 import 旧 monitor-services/旧 db）。
 *
 * 语义移植自 2.x monitor-services/notify.js：仅 pending→down、up→down 发离线；
 * down→up 发恢复；pending→up 静默记录；同状态不重复、两条通知至少间隔 60 秒，
 * 冷却期只更新状态/心跳，冷却结束若当前状态与最后已通知状态不同补发一条。
 * 正文只含名称/分组/类型/状态/本地时间/响应时间/错误类别枚举，不含目标、
 * URL、IP、端口、header、token。
 */
import type { PlatformDatabase, SqlRow, SqlValue } from '../../types/db.js';
import { clearTriggerBeat, publishTriggerEvent } from '../ai-workbench/triggers/event-publisher.js';
import type { DispatchResult } from './host-alert-dispatch.js';

export const NOTIFY_COOLDOWN_MS = 60_000;
export const NOTIFY_EVENTS: Readonly<Record<string, string>> = Object.freeze({
  down: 'service_down',
  up: 'service_recovered',
});

const ERROR_LABELS: Record<string, string> = {
  dns: '域名解析失败',
  timeout: '请求超时',
  refused: '连接被拒绝',
  reset: '连接被重置',
  tls: 'TLS 握手失败',
  http_status: '状态码不符合期望',
  content_mismatch: '响应内容不符合断言',
  slow: '响应时间超过阈值',
  redirect: '重定向异常',
  blocked_target: '目标被安全策略阻止',
  invalid_target: '目标无效',
  unsupported: '环境不支持',
  unknown: '未知错误',
};
const TYPE_LABELS: Record<string, string> = { http: 'HTTP', tcp: 'TCP', ping: 'Ping' };
// 列名与 NotifyStateFields 键一一对应；顺序即既有 UPDATE 的赋值顺序。
const NOTIFY_COLUMNS: ReadonlyArray<readonly [keyof NotifyStateFields, string]> = [
  ['lastNotifiedStatus', 'last_notified_status'],
  ['lastNotifiedAt', 'last_notified_at'],
  ['lastNotifyResult', 'last_notify_result'],
  ['lastNotifyDetail', 'last_notify_detail'],
];

export interface NotifyOutcome {
  delivered?: boolean;
  matched?: number;
  queued?: number;
  deliveredCount?: number;
  failedCount?: number;
  deliveredChannelIds?: number[];
}

export interface NotifyPayload {
  eventType?: string;
  eventKey?: string;
  objectName?: unknown;
  title?: unknown;
  message?: unknown;
  minIntervalMinutes?: number;
  skipChannelIds?: number[];
  onSettled?: ((outcome: NotifyOutcome) => void) | null;
}

export type DispatchSeam = (payload: NotifyPayload) => DispatchResult | null | undefined;

export type DispatchSeamInput =
  | ((payload: NotifyPayload) => DispatchResult | null | undefined)
  | {
      dispatch?: (payload: NotifyPayload) => DispatchResult | null | undefined;
      handle?: (payload: NotifyPayload) => DispatchResult | null | undefined;
    }
  | null
  | undefined;

/** SQL 行 → 读取视图的输入 seam：字段可选（调用方可能只传部分列），读取处仍走既有守卫。 */
export type MonitorLike = SqlRow & {
  id: number;
  name?: string;
  group_name?: string | null;
  type?: string;
  notify_enabled?: SqlValue;
  enabled?: SqlValue;
  last_notified_status?: SqlValue;
  last_notified_at?: string | null;
  last_error_type?: string | null;
  last_response_ms?: number | null;
  status?: SqlValue;
};

export interface NotifyResult {
  errorType?: string | null;
  responseMs?: number | null;
  slowLimitMs?: number | null;
}

export interface LogSink {
  warn?: (message: string, fields?: Record<string, unknown>) => void;
  info?: (message: string, fields?: Record<string, unknown>) => void;
  error?: (message: string, fields?: Record<string, unknown>) => void;
}

export interface NotifyStateFields {
  lastNotifiedStatus?: string;
  lastNotifiedAt?: string;
  lastNotifyResult?: string;
  lastNotifyDetail?: string;
}

export function errorTypeLabel(type: string): string {
  return ERROR_LABELS[type] || ERROR_LABELS.unknown;
}

function parseTime(value: unknown): number | null {
  const time = Date.parse(String(value || ''));
  return Number.isFinite(time) ? time : null;
}

export function formatLocalTime(ms: number): string {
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
}: {
  prevStatus?: string | null;
  nextStatus?: string | null;
  lastNotifiedStatus?: string | null;
  lastNotifiedAt?: string | null;
  nowMs: number;
}): string {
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

export function buildNotificationMessage({
  monitor,
  targetStatus,
  result,
  nowMs,
  maintenanceEnded = false,
}: {
  monitor: MonitorLike;
  targetStatus: string;
  result?: NotifyResult | null;
  nowMs: number;
  maintenanceEnded?: boolean;
}): string {
  const typeKey: string = monitor.type ?? '';
  const lines = [
    `服务：${monitor.name}`,
    `分组：${monitor.group_name || '未分组'}`,
    `类型：${TYPE_LABELS[typeKey] || monitor.type}`,
    `状态：${targetStatus === 'down' ? '离线' : '恢复'}`,
    `时间：${formatLocalTime(nowMs)}`,
  ];
  if (targetStatus === 'up') {
    lines.push(`响应时间：${Number.isFinite(result?.responseMs) ? result?.responseMs : '—'} ms`);
  } else {
    const errorType: string = result?.errorType ?? '';
    lines.push(`错误类型：${errorTypeLabel(errorType)}`);
    // slow 显示实际毫秒与阈值（数值可公开）；content_mismatch 不显示断言值。
    if (result?.errorType === 'slow' && Number.isFinite(result.slowLimitMs)) {
      lines.push(
        `响应时间：${Number.isFinite(result.responseMs) ? result.responseMs : '—'} ms（阈值 ${result.slowLimitMs} ms）`,
      );
    }
  }
  if (maintenanceEnded) lines.push('维护窗口已结束，服务仍离线');
  return lines.join('\n');
}

function writeNotifyState(
  db: PlatformDatabase,
  monitorId: unknown,
  fields: NotifyStateFields,
): void {
  const columns = [];
  const values = [];
  for (const [key, column] of NOTIFY_COLUMNS) {
    if (fields[key] === undefined) continue;
    columns.push(`${column} = ?`);
    values.push(fields[key]);
  }
  if (!columns.length) return;
  db.prepare(`UPDATE service_monitors SET ${columns.join(', ')} WHERE id = ?`).run(
    ...values,
    Number(monitorId),
  );
}

/** catch 变量（unknown）的异常对象边界视图：只读取既有 name/message。 */
function errorLike(err: unknown) {
  return err as { name?: unknown; message?: unknown } | null | undefined;
}

function dispatchOf(notify: DispatchSeamInput): DispatchSeam | null {
  if (typeof notify === 'function') return notify;
  if (notify && typeof notify.dispatch === 'function') {
    return (payload) => (notify.dispatch as DispatchSeam)(payload);
  }
  return null;
}

/**
 * 把通知 seam（函数 / 对象 .dispatch / 对象 .handle）归一为 dispatch(payload)。
 * 未注入或形状不认识时返回 null（调用方按“无渠道”处理）。
 */
export function createDispatchSeam(delivery: DispatchSeamInput): DispatchSeam | null {
  if (typeof delivery === 'function') return (payload) => delivery(payload);
  if (delivery && typeof delivery.dispatch === 'function') {
    return (payload) => (delivery.dispatch as DispatchSeam)(payload);
  }
  if (delivery && typeof delivery.handle === 'function')
    return (payload) => (delivery.handle as DispatchSeam)(payload);
  return null;
}

const NO_CHANNEL_DETAIL = '没有启用且订阅服务通知的渠道';

/** 服务状态通知 payload（含维护结束补发；eventKey 保持稳定，skipChannelIds 供部分成功重试）。 */
export function serviceNotificationPayload({
  monitor,
  targetStatus,
  result,
  nowMs,
  maintenanceEnded = false,
  skipChannelIds = [],
}: {
  monitor: MonitorLike;
  targetStatus: string;
  result?: NotifyResult | null;
  nowMs: number;
  maintenanceEnded?: boolean;
  skipChannelIds?: number[];
}): NotifyPayload {
  return {
    eventType: NOTIFY_EVENTS[targetStatus],
    eventKey: `service-${monitor.id}-${targetStatus}`,
    objectName: monitor.name,
    title: targetStatus === 'down' ? `服务离线：${monitor.name}` : `服务恢复：${monitor.name}`,
    message: buildNotificationMessage({ monitor, targetStatus, result, nowMs, maintenanceEnded }),
    minIntervalMinutes: 0,
    ...(skipChannelIds.length ? { skipChannelIds } : {}),
  };
}

function skipNotify(db: PlatformDatabase, monitorId: unknown, detail: string) {
  writeNotifyState(db, monitorId, { lastNotifyResult: 'skipped', lastNotifyDetail: detail });
  return { result: 'skipped', detail };
}

/** 服务离线事件接入（AC-04）：只 down 边沿、白名单字段；恢复不发布（无 service_recovered 目录键）。 */
function publishServiceDownEvent({
  monitor,
  targetStatus,
  result,
}: {
  monitor: MonitorLike;
  targetStatus: string;
  result?: NotifyResult | null;
}): void {
  if (targetStatus !== 'down') return;
  publishTriggerEvent({
    eventKey: 'service_down',
    objectKey: `monitor:${Number(monitor.id)}`,
    objectName: safeNotifyName(monitor.name, `监控 ${monitor.id}`),
    fields: {
      monitorId: Number(monitor.id),
      group: safeNotifyName(monitor.group_name, ''),
      monitorType: safeNotifyName(monitor.type, 'http'),
      errorKind: safeNotifyName(result?.errorType, 'unknown'),
    },
  });
}

function dispatchStatusChange({
  db,
  notify,
  monitor,
  targetStatus,
  result,
  nowMs,
  maintenanceEnded = false,
}: {
  db: PlatformDatabase;
  notify: DispatchSeamInput;
  monitor: MonitorLike;
  targetStatus: string;
  result?: NotifyResult | null;
  nowMs: number;
  maintenanceEnded?: boolean;
}) {
  const dispatch = dispatchOf(notify);
  if (!dispatch) return skipNotify(db, monitor.id, NO_CHANNEL_DETAIL);
  publishServiceDownEvent({ monitor, targetStatus, result });
  // AC-09-1（批次 3）：恢复（up）路径清除 service_down 的窗口节拍——恢复后短期内再次
  // 离线不被 down 事件窗口吞掉（漏报防护）。down 边沿不触达本分支，窗口型行为不变。
  if (targetStatus !== 'down') clearTriggerBeat('service_down', `monitor:${Number(monitor.id)}`);
  const payload: NotifyPayload = {
    ...serviceNotificationPayload({ monitor, targetStatus, result, nowMs, maintenanceEnded }),
    onSettled: (outcome: NotifyOutcome) => {
      if (outcome?.delivered) {
        writeNotifyState(db, monitor.id, {
          lastNotifiedStatus: targetStatus,
          lastNotifiedAt: new Date(nowMs).toISOString(),
          lastNotifyResult: 'success',
          lastNotifyDetail: '已投递通知渠道',
        });
        return;
      }
      // 全部渠道失败：清空已通知状态，保留时间用于冷却，下次状态变化允许重试。
      writeNotifyState(db, monitor.id, {
        lastNotifiedStatus: '',
        lastNotifyResult: 'failed',
        lastNotifyDetail: '通知渠道投递失败，将重试',
      });
    },
  };
  const outcome = dispatch(payload);
  if (Number(outcome?.queued) > 0) {
    return { result: 'success', detail: '已提交通知渠道' };
  }
  if (Number(outcome?.matched) > 0) {
    return { result: 'failed', detail: '通知渠道投递失败，将重试' };
  }
  return skipNotify(db, monitor.id, NO_CHANNEL_DETAIL);
}

/** 落库后的监控行（含 last_notified_*）；返回 { result, detail }。 */
export function processStatusChange({
  db,
  notify,
  monitor,
  prevStatus,
  nextStatus,
  result,
  nowMs,
  log = null,
}: {
  db: PlatformDatabase;
  notify: DispatchSeamInput;
  monitor: MonitorLike;
  prevStatus?: string | null;
  nextStatus: string;
  result?: NotifyResult | null;
  nowMs: number;
  log?: LogSink | null;
}) {
  try {
    const action = decideNotification({
      prevStatus,
      nextStatus,
      lastNotifiedStatus: String(monitor.last_notified_status || ''),
      lastNotifiedAt: monitor.last_notified_at,
      nowMs,
    });
    if (action === 'none') return { result: 'none', detail: '' };
    if (action === 'silent-up') {
      writeNotifyState(db, monitor.id, {
        lastNotifiedStatus: 'up',
        lastNotifyResult: 'none',
        lastNotifyDetail: '首次成功，未发送通知',
      });
      return { result: 'none', detail: '首次成功，未发送通知' };
    }
    if (action === 'cooldown') return skipNotify(db, monitor.id, '通知冷却中，稍后补发');
    if (!monitor.notify_enabled || !monitor.enabled) {
      return skipNotify(db, monitor.id, '监控项通知已关闭');
    }
    return dispatchStatusChange({
      db,
      notify,
      monitor,
      targetStatus: nextStatus === 'up' ? 'up' : 'down',
      result,
      nowMs,
    });
  } catch (err) {
    try {
      log?.warn?.('服务状态通知处理失败', { name: errorLike(err)?.name });
    } catch {
      /* 日志失败不影响调度 */
    }
    return { result: 'failed', detail: '通知处理异常' };
  }
}

/** 维护结束补发：仅在待补发且当前仍离线时调用；维护前已发离线不重复。 */
export function sendMaintenanceEndedNotification({
  db,
  notify,
  monitor,
  nowMs,
}: {
  db: PlatformDatabase;
  notify: DispatchSeamInput;
  monitor: MonitorLike;
  nowMs: number;
}) {
  if (!monitor?.enabled || !monitor?.notify_enabled) {
    return skipNotify(db, monitor.id, '监控项通知已关闭');
  }
  if (String(monitor.last_notified_status || '') === 'down') {
    return { result: 'none', detail: '' };
  }
  return dispatchStatusChange({
    db,
    notify,
    monitor,
    targetStatus: 'down',
    result: { errorType: monitor.last_error_type || '', responseMs: monitor.last_response_ms },
    nowMs,
    maintenanceEnded: true,
  });
}

const NOTIFY_NAME_MAX = 60;
const SYNC_ERROR_LABELS: Readonly<Record<string, string>> = Object.freeze({
  timeout: '请求超时',
  dns: 'DNS 解析失败',
  blocked_private: '被安全策略阻止（内网/本机）',
  http_4xx: '上游返回 HTTP 4xx',
  http_5xx: '上游返回 HTTP 5xx',
  tls: 'TLS 证书错误',
  connect: '网络连接失败',
  // 4.26.0：内容校验类细分（R27：优先按状态码/extra.reason 判定，不靠文案子串）。
  validation_failed: '内容校验未通过',
  content_too_large: '来源内容超过大小限制',
  no_rules: '来源内容没有可用的规则行',
  unknown_content: '来源内容全部是未知格式的行',
});
// eslint-disable-next-line no-control-regex -- 通知展示剥离 C0 控制字符与 DEL
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g;

interface SyncErrorView {
  message?: unknown;
  status?: unknown;
  extra?: { code?: unknown; reason?: unknown };
}

/** 422 校验失败的细分 reason → 通知类别（extra.reason 由 syncContentInvalid 写入）。 */
function validationErrorKind(reason: unknown): string {
  if (reason === 'content_too_large') return 'content_too_large';
  if (reason === 'no_rules') return 'no_rules';
  if (reason === 'unknown_content') return 'unknown_content';
  return 'validation_failed';
}

/**
 * 把同步失败归一到稳定的通知错误类别（不携带原始异常）：
 * 优先按错误的结构化字段（HTTP 状态码 / extra.reason / extra.code）判定，
 * 旧文案子串匹配只作为非 HttpError 的兜底——不再把 422 校验失败误报为「网络连接失败」。
 */
function syncErrorKind(err: SyncErrorView | null | undefined): string {
  const status = Number(err?.status);
  const extra = err?.extra;
  if (status === 422 || extra?.code === 'validation_failed') {
    return validationErrorKind(extra?.reason);
  }
  if (status === 504) return 'timeout';
  if (Number.isFinite(status) && status >= 400) {
    return status >= 500 ? 'http_5xx' : 'http_4xx';
  }
  const text = String(err?.message || '');
  if (text.includes('超时')) return 'timeout';
  if (text.includes('无法解析')) return 'dns';
  if (text.includes('内网') || text.includes('本地网络')) return 'blocked_private';
  const http = text.match(/HTTP (\d{3})/);
  if (http) return Number(http[1]) >= 500 ? 'http_5xx' : 'http_4xx';
  if (text.includes('TLS') || text.includes('证书')) return 'tls';
  return 'connect';
}

function sourceHost(value: unknown): string {
  const first = String(value || '')
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .find(Boolean);
  // 无有效行时 base 的 new URL(undefined) 会抛错并被下面的 catch 归一为 ''。
  if (first === undefined) return '';
  try {
    return new URL(first).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function safeNotifyName(value: unknown, fallback: string): string {
  const text = String(value ?? '')
    .replace(CONTROL_PATTERN, ' ')
    .trim();
  return (text || fallback).slice(0, NOTIFY_NAME_MAX);
}

interface SourceRow {
  id?: unknown;
  name?: unknown;
  kind?: unknown;
  source_url?: unknown;
}

interface EventStateCleaner {
  clearEventState?: (eventType: string, eventKey: string) => unknown;
}

/**
 * 来源同步失败通知：只含稳定错误类别与 host，不透传含 token 的原始 URL。
 * 缺-A 修复：同址发布触发器事件 `source_sync_failed`（目录字段 resourceId/
 * resourceType/errorKind，renderKeys 声明可渲染；窗口 24h 节拍由馈线保证）——
 * 与既有渠道通知旁路（不增不吞）。
 */
export function buildSourceSyncFailurePayload(
  row: SourceRow | null | undefined,
  err: { message?: unknown } | null | undefined,
) {
  const name = safeNotifyName(row?.name, `资源 ${row?.id}`);
  const kind = syncErrorKind(err as SyncErrorView | null | undefined);
  publishTriggerEvent({
    eventKey: 'source_sync_failed',
    objectKey: `resource:${Number(row?.id) || 0}`,
    objectName: name,
    fields: {
      resourceId: Number(row?.id) || 0,
      resourceType: safeNotifyName(row?.kind, '未知'),
      errorKind: kind,
    },
  });
  return {
    eventType: 'source_sync_failed',
    eventKey: String(row?.id),
    objectName: name,
    title: `来源同步失败：${name}`,
    message: `资源「${name}」（${safeNotifyName(row?.kind, '未知')}）自动同步失败：${SYNC_ERROR_LABELS[kind] || '网络连接失败'}。host：${sourceHost(row?.source_url) || '未知'}。`,
    minIntervalMinutes: 24 * 60,
  };
}

/** 同步成功后清理对应事件的 24h 去重状态；seam 不支持时静默跳过。 */
export function clearSourceSyncEventState(notificationDelivery: unknown, eventKey: unknown): void {
  try {
    (notificationDelivery as EventStateCleaner | null | undefined)?.clearEventState?.(
      'source_sync_failed',
      String(eventKey),
    );
  } catch {
    /* 清理失败只是可能抑制下一次同类通知 */
  }
}
