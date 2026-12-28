/*
 * B6a 通知派发（3.0 注入版）：渠道读取/事件去重/有界队列/失败重试/单次投递 + AI 网关批量报错告警。
 * 队列与重试在 notify-delivery-queue.ts；本文件负责任务选择、按渠道去重、记录与 AI 告警。
 * 只使用 3.0 db 与注入 crypto；复用 notifications 的纯投递链（不 import 旧 db）。
 */
import { moduleLogger, errText } from '../../infra/logger.js';
import { outboundFetch } from '../../infra/outbound-http.js';
import { redactPatTokens } from '../../shared/pat-redact.js';
import { clampText } from '../b3b/text.js';
import { buildChannelRequestWithDeps } from '../notifications/delivery/request.js';
import { deliverOnceWithDeps } from '../notifications/delivery/deliver.js';
import { isRetryableFailure } from '../notifications/delivery/errors.js';
import { deliverTriggerOnceWithDeps } from './trigger-notify-seam.js';
import { timing } from '../notifications/delivery/timing.js';

import {
  NOTIFY_CONCURRENCY,
  NOTIFY_MAX_ATTEMPTS,
  NOTIFY_QUEUE_LIMIT,
  createDeliveryQueue,
} from './notify-delivery-queue.js';
import type { DispatchOutcome, QueueRecord } from './notify-delivery-queue.js';
import type { PlatformDatabase, SqlRow, SqlValue } from '../../types/db.js';
import type { NotifyPayload } from './monitor-notify.js';
import { alertName, publishAiGatewayBurstEvent } from './ai-burst-event.js';

export { NOTIFY_CONCURRENCY, NOTIFY_MAX_ATTEMPTS, NOTIFY_QUEUE_LIMIT };

const LOG = 'b6a-notify';
const AI_EVENT = 'ai_gateway_error_burst';
export const AI_FAILURE_WINDOW_MS = 10 * 60 * 1000;
export const AI_FAILURE_THRESHOLD = 5;
export const AI_FAILURE_COOLDOWN_MINUTES = 30;
export const AI_FAILURE_MAX_ENTRIES = 200;
export const AI_FAILURE_MAX_KEYS = 500;
export const DEDUPE_DEFAULT_MINUTES = 10;

const CATEGORY_LABELS: Record<string, string> = {
  stream_error: '流式中途错误',
  upstream_rate_limited: '上游限流 429',
  upstream_rejected: '上游拒绝请求 400/422',
  upstream_auth: '上游认证/接口地址错误',
  upstream_unavailable: '上游不可用/超时',
  gateway_error: '网关内部/配置错误',
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TITLE_MAX = 160;
const URL_PATTERN = /https?:\/\/\S+/gi,
  CHANNEL_KEY_RE = /^ch\d+\|/;
// eslint-disable-next-line no-control-regex -- reason 脱敏
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g;

interface NotifierLog {
  warn: (message: string, fields?: Record<string, unknown>) => void;
}

interface NotificationChannelRow extends SqlRow {
  id: number;
  name: string;
  type: string;
  enabled: SqlValue;
  events: SqlValue;
  config_encrypted: SqlValue;
}

export interface DeliveryChannel {
  id: number;
  name?: string;
  type?: string;
  enabled: boolean;
  events: string[];
  config: Record<string, unknown> | null;
}

interface EventStateRow extends SqlRow {
  last_dispatched_at: string;
}

export interface FailureEntry {
  at: number;
  category: string;
  clientStatus: number;
  upstreamStatus: number;
  streamError: boolean;
  requestId: string;
}

export interface AiFailureInput {
  aggregateId?: unknown;
  aggregateName?: unknown;
  model?: unknown;
  errorType?: string;
  clientStatus?: unknown;
  upstreamStatus?: unknown;
  streamError?: unknown;
  requestId?: unknown;
}

interface AiContext {
  db: PlatformDatabase;
  log: NotifierLog;
  now: () => number;
  failures: Map<string, FailureEntry[]>;
}

interface SelectedChannel {
  channel: DeliveryChannel;
  channelKey: string;
  claimed: boolean;
}
interface CryptoSeam {
  decryptSecret?: (payload: SqlValue) => string | null;
}

interface NotifierContext extends AiContext {
  crypto?: CryptoSeam | null;
  deliveryDeps: { clampText: typeof clampText; fetchImpl: typeof outboundFetch; now: () => number };
  queue: ReturnType<typeof createDeliveryQueue>;
}

/** catch 变量（unknown）的异常对象边界视图：只读取既有 name/message。 */
const errLike = (err: unknown) => err as { name?: unknown; message?: unknown } | null | undefined;
function sanitizeReason(value: unknown, max = 200): string {
  return redactPatTokens(String(value ?? ''))
    .replace(URL_PATTERN, '[url]')
    .replace(CONTROL_PATTERN, ' ')
    .trim()
    .slice(0, max);
}

function parseEvents(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function parseConfig(
  crypto: CryptoSeam | null | undefined,
  row: NotificationChannelRow | null | undefined,
): Record<string, unknown> | null {
  if (!row?.config_encrypted) return null;
  const plain = crypto?.decryptSecret?.(row.config_encrypted);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 去重键编码：`ch<channelId>|<encodeURIComponent(baseKey)>`，避免分隔符/通配符碰撞。 */
export function eventChannelKey(channelId: unknown, baseKey: unknown): string {
  return `ch${Number(channelId) || 0}|${encodeURIComponent(String(baseKey))}`;
}

function recordDelivery(ctx: NotifierContext, record: QueueRecord): void {
  try {
    ctx.db
      .prepare(
        `INSERT INTO notification_deliveries
           (created_at, event_type, object_name, channel_id, channel_name, result, reason, attempts, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        new Date(ctx.now()).toISOString(),
        String(record.eventType),
        clampText(record.objectName, 200),
        Number(record.channel?.id) || null,
        clampText(record.channel?.name || '', 100),
        record.result,
        sanitizeReason(record.reason, 200),
        Math.max(0, Math.trunc(record.attempts) || 0),
        Math.max(0, Math.round(Number(record.durationMs) || 0)),
      );
  } catch (err) {
    ctx.log.warn('通知投递记录写入失败', { name: errLike(err)?.name });
  }
}

function readChannelState(
  ctx: NotifierContext,
  type: string,
  channelKey: string,
): EventStateRow | null {
  try {
    return (
      (ctx.db
        .prepare('SELECT * FROM notification_event_state WHERE event_type = ? AND event_key = ?')
        .get(type, channelKey) as EventStateRow | undefined) || null
    );
  } catch {
    return null;
  }
}

function writeChannelState(
  ctx: NotifierContext,
  type: string,
  channelKey: string,
  objectName: unknown,
): void {
  try {
    ctx.db
      .prepare(
        `INSERT INTO notification_event_state
          (event_type, event_key, object_name, last_dispatched_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(event_type, event_key) DO UPDATE SET
           object_name = excluded.object_name,
           last_dispatched_at = excluded.last_dispatched_at`,
      )
      .run(type, channelKey, clampText(objectName, 200), new Date(ctx.now()).toISOString());
  } catch (err) {
    ctx.log.warn('通知事件状态写入失败', { eventType: type, name: errLike(err)?.name });
  }
}

function deleteChannelState(ctx: NotifierContext, type: string, channelKey: string): void {
  try {
    ctx.db
      .prepare('DELETE FROM notification_event_state WHERE event_type = ? AND event_key = ?')
      .run(type, channelKey);
  } catch (err) {
    ctx.log.warn('通知事件状态清理失败', { eventType: type, name: errLike(err)?.name });
  }
}

/** 清理某事件类型 + 基础事件键下所有渠道的去重状态（恢复/同步成功/全失败）。 */
function clearEventState(ctx: NotifierContext, eventType: unknown, eventKey: unknown): void {
  try {
    const type = String(eventType);
    const base = String(eventKey);
    const encoded = encodeURIComponent(base);
    const rows = ctx.db
      .prepare('SELECT event_key FROM notification_event_state WHERE event_type = ?')
      .all(type) as { event_key: string }[];
    const remove = ctx.db.prepare(
      'DELETE FROM notification_event_state WHERE event_type = ? AND event_key = ?',
    );
    for (const row of rows) {
      const stored = String(row.event_key);
      if (
        stored === base ||
        (CHANNEL_KEY_RE.test(stored) && stored.slice(stored.indexOf('|') + 1) === encoded)
      ) {
        remove.run(type, stored);
      }
    }
  } catch (err) {
    ctx.log.warn('通知事件状态清理失败', {
      eventType: String(eventType),
      name: errLike(err)?.name,
    });
  }
}

function listChannels(ctx: NotifierContext): DeliveryChannel[] {
  const rows = ctx.db
    .prepare(
      "SELECT * FROM notification_channels WHERE enabled = 1 AND type IN ('webhook', 'email') ORDER BY id ASC",
    )
    .all() as NotificationChannelRow[];
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    type: row.type,
    enabled: Boolean(row.enabled),
    events: parseEvents(row.events),
    config: parseConfig(ctx.crypto, row),
  }));
}

function readDedupeMinutes(ctx: NotifierContext): number {
  try {
    const row = ctx.db
      .prepare("SELECT value FROM settings WHERE key = 'notification_dedupe_minutes'")
      .get() as { value?: unknown } | undefined;
    const value = Number(String(row?.value ?? '').trim());
    if (Number.isInteger(value) && value >= 1 && value <= 60) return value;
  } catch {
    /* 缺表/读取失败回退默认 */
  }
  return DEDUPE_DEFAULT_MINUTES;
}

function resolveWindowMinutes(ctx: NotifierContext, explicit: unknown): number {
  if (explicit !== undefined && explicit !== null) {
    const value = Number(explicit);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }
  return readDedupeMinutes(ctx);
}

function selectChannels(
  ctx: NotifierContext,
  type: string,
  key: string,
  channels: DeliveryChannel[],
  windowMinutes: number,
  objectName: unknown,
): SelectedChannel[] {
  const selected: SelectedChannel[] = [];
  const windowMs = windowMinutes * 60_000;
  for (const channel of channels) {
    const channelKey = eventChannelKey(channel.id, key);
    let claimed = false;
    if (windowMinutes > 0) {
      const state = readChannelState(ctx, type, channelKey);
      const last = Date.parse(String(state?.last_dispatched_at || ''));
      if (Number.isFinite(last) && ctx.now() - last < windowMs) continue;
      writeChannelState(ctx, type, channelKey, objectName);
      claimed = true;
    }
    selected.push({ channel, channelKey, claimed });
  }
  return selected;
}

function enqueueSelected(
  ctx: NotifierContext,
  {
    type,
    selected,
    objectName,
    title,
    message,
    onSettled,
  }: {
    type: string;
    selected: SelectedChannel[];
    objectName: unknown;
    title: unknown;
    message: unknown;
    onSettled: ((outcome: DispatchOutcome) => void) | null;
  },
): { matched: number; queued: number; skipped?: number } {
  const body = {
    eventType: type,
    objectName: clampText(objectName, 200),
    title: clampText(title, 200),
    message: clampText(message, 4000),
  };
  const specs = selected.map((item) => ({
    channel: item.channel,
    body,
    eventType: type,
    channelKey: item.channelKey,
    claimed: item.claimed,
  }));
  const { queued, dropped } = ctx.queue.enqueue(specs, {
    type,
    matched: selected.length,
    onSettled,
  });
  return { matched: selected.length, queued, ...(dropped ? { skipped: dropped } : {}) };
}

function eligibleChannels(ctx: NotifierContext, type: string, skipIds: unknown): DeliveryChannel[] {
  const skip = new Set(Array.isArray(skipIds) ? skipIds.map((id) => Number(id)) : []);
  return listChannels(ctx).filter(
    (channel) =>
      channel.enabled &&
      channel.config &&
      channel.events.includes(type) &&
      !skip.has(Number(channel.id)),
  );
}

function dispatch(
  ctx: NotifierContext,
  payload: NotifyPayload = {},
): { matched: number; queued: number; deduped?: boolean; closing?: boolean; skipped?: number } {
  const {
    eventType,
    eventKey,
    objectName = '',
    title = '',
    message = '',
    onSettled = null,
  } = payload;
  const type = String(eventType || '');
  const key = String(eventKey || '');
  if (!type || !key) return { matched: 0, queued: 0 };
  if (ctx.queue.isClosing()) {
    ctx.log.warn('通知派发已停止，忽略新事件', { eventType: type });
    return { matched: 0, queued: 0, closing: true };
  }
  try {
    const windowMinutes = resolveWindowMinutes(ctx, payload.minIntervalMinutes);
    const eligible = eligibleChannels(ctx, type, payload.skipChannelIds);
    const selected = selectChannels(ctx, type, key, eligible, windowMinutes, objectName);
    if (selected.length === 0) {
      return { matched: 0, queued: 0, ...(eligible.length ? { deduped: true } : {}) };
    }
    return enqueueSelected(ctx, {
      type,
      selected,
      objectName,
      title,
      message,
      onSettled: onSettled as ((outcome: DispatchOutcome) => void) | null,
    });
  } catch (err) {
    ctx.log.warn('事件派发失败', { eventType: type, error: errText(errLike(err)) });
    return { matched: 0, queued: 0 };
  }
}

function categorize({
  errorType = '',
  clientStatus = 0,
  upstreamStatus = 0,
  streamError = false,
}: AiFailureInput): string {
  const client = Number(clientStatus) || 0;
  const upstream = Number(upstreamStatus) || 0;
  if (streamError) return 'stream_error';
  if (client === 499 || client === 0) return '';
  if (upstream === 400 || upstream === 422) return 'upstream_rejected';
  if (upstream === 401 || upstream === 403 || upstream === 404) return 'upstream_auth';
  if (upstream === 429 || client === 429) return 'upstream_rate_limited';
  if ((upstream >= 500 && upstream <= 599) || upstream === 408 || upstream === 504) {
    return 'upstream_unavailable';
  }
  if (client >= 500) return errorType === 'upstream' ? 'upstream_unavailable' : 'gateway_error';
  return '';
}

function formatRecentStatus(last: FailureEntry | null | undefined): string {
  if (!last) return '最近状态：未知';
  if (last.streamError) return '最近状态：HTTP 200（流式中途错误）';
  const client = Number(last.clientStatus) || 0;
  const upstream = Number(last.upstreamStatus) || 0;
  if (upstream > 0) return `最近状态：HTTP ${client}（上游 ${upstream}）`;
  return `最近状态：HTTP ${client}（未取得上游状态码）`;
}

function buildAlertPayload(failure: AiFailureInput, list: FailureEntry[]): NotifyPayload {
  const agg = alertName(failure.aggregateName) || '未命名聚合';
  const modelName = alertName(failure.model) || '未知模型';
  const categories = new Map();
  for (const item of list) categories.set(item.category, (categories.get(item.category) || 0) + 1);
  const categoryText = [...categories.entries()]
    .map(([name, count]) => `${CATEGORY_LABELS[name] || '其他'} ${count} 次`)
    .join('、');
  const last = list[list.length - 1];
  const lines = [
    `聚合：${agg}`,
    `模型：${modelName}`,
    '统计窗口：最近 10 分钟',
    `失败次数：${list.length} 次（按客户端请求计，故障转移与重试不重复计）`,
    `错误类别：${categoryText || '未知'}`,
    formatRecentStatus(last),
  ];
  if (UUID_RE.test(last.requestId)) lines.push(`最近请求 ID：${last.requestId}`);
  lines.push('请到「统计与日志 → 访问日志」筛 AI 查看详情；本通知不含请求内容。');
  return {
    eventType: AI_EVENT,
    objectName: `${agg} / ${modelName}`,
    title: `AI 网关批量报错：${agg} / ${modelName}`.slice(0, TITLE_MAX),
    message: lines.join('\n').slice(0, 1000),
    minIntervalMinutes: AI_FAILURE_COOLDOWN_MINUTES,
    eventKey: `${Number(failure.aggregateId) || 0}|${alertName(failure.model)}`,
  };
}

function pruneFailures(ctx: AiContext, now: number): void {
  for (const [key, list] of ctx.failures) {
    const kept = list.filter((item) => now - item.at < AI_FAILURE_WINDOW_MS);
    if (kept.length) ctx.failures.set(key, kept);
    else ctx.failures.delete(key);
  }
}

/** 全局上限：按各 key 最后活跃时间升序淘汰（同时间按 key 字典序），确定性。 */
function evictFailureKeys(ctx: AiContext, maxKeys: number): void {
  if (ctx.failures.size <= maxKeys) return;
  const ranked = [...ctx.failures.entries()]
    .map(([key, list]) => ({ key, lastAt: list[list.length - 1]?.at ?? 0 }))
    .sort((a, b) => a.lastAt - b.lastAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const item of ranked.slice(0, ctx.failures.size - maxKeys)) ctx.failures.delete(item.key);
}

function handleAiFailure(
  ctx: AiContext,
  dispatchFn: (payload: NotifyPayload) => unknown,
  failure: AiFailureInput = {},
): void {
  const now = ctx.now();
  pruneFailures(ctx, now);
  const category = categorize(failure);
  if (!category) return;
  const key = `${Number(failure.aggregateId) || 0}|${alertName(failure.model)}`;
  const list = (ctx.failures.get(key) || []).filter((item) => now - item.at < AI_FAILURE_WINDOW_MS);
  list.push({
    at: now,
    category,
    clientStatus: Number(failure.clientStatus) || 0,
    upstreamStatus: Number(failure.upstreamStatus) || 0,
    streamError: Boolean(failure.streamError),
    requestId: String(failure.requestId || ''),
  });
  ctx.failures.set(key, list.slice(-AI_FAILURE_MAX_ENTRIES));
  evictFailureKeys(ctx, AI_FAILURE_MAX_KEYS);
  if (list.length < AI_FAILURE_THRESHOLD) return;
  publishAiGatewayBurstEvent(failure, list);
  dispatchFn(buildAlertPayload(failure, list));
}

function handle(
  ctx: NotifierContext,
  input: NotifyPayload & AiFailureInput = {},
):
  | { matched: number; queued: number; deduped?: boolean; closing?: boolean; skipped?: number }
  | undefined {
  if (input && typeof input === 'object' && typeof input.eventType === 'string') {
    return dispatch(ctx, input);
  }
  handleAiFailure(ctx, (payload) => dispatch(ctx, payload), input);
  return undefined;
}

/** 投递队列构造（自 createNotificationDispatcher 迁出守 60 行函数上限）。 */
function buildDeliveryQueue(
  ctx: NotifierContext,
  deliveryDeps: NotifierContext['deliveryDeps'],
  log: NotifierLog,
): ReturnType<typeof createDeliveryQueue> {
  return createDeliveryQueue({
    log,
    deliver: (channel, body, signal) =>
      deliverOnceWithDeps(deliveryDeps, { channel, payload: body, signal }),
    isRetryable: isRetryableFailure,
    delayList: () => timing.retryDelaysMs,
    errorText: (err) => errText(errLike(err)),
    sanitize: (value) => sanitizeReason(value),
    onRecord: (record) => recordDelivery(ctx, record),
    onRelease: (type, key) => deleteChannelState(ctx, type, key),
  });
}

export function createNotificationDispatcher({
  db,
  crypto,
  clock,
}: {
  db: PlatformDatabase;
  crypto?: CryptoSeam | null;
  clock?: () => number;
}) {
  const now = typeof clock === 'function' ? clock : () => Date.now();
  const log = moduleLogger(LOG);
  const deliveryDeps = Object.freeze({
    clampText,
    fetchImpl: outboundFetch,
    now,
  });
  const ctx: NotifierContext = {
    db,
    crypto,
    log,
    now,
    deliveryDeps,
    failures: new Map<string, FailureEntry[]>(),
    queue: null as unknown as ReturnType<typeof createDeliveryQueue>,
  };
  ctx.queue = buildDeliveryQueue(ctx, deliveryDeps, log);
  return {
    handle: (input: NotifyPayload & AiFailureInput) => handle(ctx, input),
    dispatch: (payload: NotifyPayload) => dispatch(ctx, payload),
    clearEventState: (eventType: unknown, eventKey: unknown) =>
      clearEventState(ctx, eventType, eventKey),
    /** 测试渠道投递 seam：单次尝试、不写通知记录（由管理服务层记录）。 */
    deliverOnce: (channel: DeliveryChannel, payload: Record<string, unknown>) =>
      deliverOnceWithDeps(deliveryDeps, { channel, payload: payload as never }),
    /** 触发器通知定向投递缝（AC-10）：实现迁 trigger-notify-seam.ts（守 600 行）。 */
    deliverTriggerOnce: (input: {
      channelId: number;
      title: string;
      body: string;
      eventType: string;
      dedupeKey: string;
    }) => deliverTriggerOnceWithDeps(deliveryDeps, ctx, input),
    flush: (timeoutMs?: number) => ctx.queue.flush(timeoutMs),
    close: (timeoutMs?: number) => ctx.queue.close(timeoutMs),
    __test: {
      buildChannelRequest: (channel: DeliveryChannel, payload: Record<string, unknown>) =>
        buildChannelRequestWithDeps(deliveryDeps, channel, payload as never),
      failureKeyCount: () => ctx.failures.size,
      failureKeys: () => [...ctx.failures.keys()],
      eventChannelKey,
      queueDepth: () => ctx.queue.queueDepth(),
      activeCount: () => ctx.queue.activeCount(),
    },
  };
}
