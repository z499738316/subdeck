/*
 * B6a 通知派发（3.0 注入版）：渠道读取/事件去重/单次投递 + AI 网关批量报错告警。
 * 只使用 3.0 db 与注入 crypto；复用 notifications 的纯投递链（不 import 旧 db）。
 */
import { moduleLogger, errText } from '../../infra/logger.js';
import { outboundFetch } from '../../infra/outbound-http.js';
import { clampText } from '../b3b/text.js';
import { buildChannelRequestWithDeps } from '../notifications/delivery/request.js';
import { deliverOnceWithDeps } from '../notifications/delivery/deliver.js';
import type { PlatformDatabase, SqlRow, SqlValue } from '../../types/db.js';
import type { NotifyPayload } from './monitor-notify.js';

const LOG = 'b6a-notify';
const AI_EVENT = 'ai_gateway_error_burst';
export const AI_FAILURE_WINDOW_MS = 10 * 60 * 1000;
export const AI_FAILURE_THRESHOLD = 5;
export const AI_FAILURE_COOLDOWN_MINUTES = 30;
export const AI_FAILURE_MAX_ENTRIES = 200;
export const AI_FAILURE_MAX_KEYS = 500;

const CATEGORY_LABELS: Record<string, string> = {
  stream_error: '流式中途错误',
  upstream_rate_limited: '上游限流 429',
  upstream_rejected: '上游拒绝请求 400/422',
  upstream_auth: '上游认证/接口地址错误',
  upstream_unavailable: '上游不可用/超时',
  gateway_error: '网关内部/配置错误',
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_MAX = 60;
const TITLE_MAX = 160;

const DELIVERY_DEPS = Object.freeze({ clampText, fetchImpl: outboundFetch });

interface CryptoSeam {
  decryptSecret?: (payload: SqlValue) => string | null;
}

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

interface DeliveryChannel {
  id: number;
  name?: string;
  type?: string;
  enabled: boolean;
  events: string[];
  config: Record<string, unknown> | null;
}

interface DeliveryResult {
  ok?: boolean;
  kind?: string;
  status?: number;
  message?: string;
}

interface EventStateRow extends SqlRow {
  last_dispatched_at: string;
}

interface FailureEntry {
  at: number;
  category: string;
  clientStatus: number;
  upstreamStatus: number;
  streamError: boolean;
  requestId: string;
}

interface AiFailureInput {
  aggregateId?: unknown;
  aggregateName?: unknown;
  model?: unknown;
  errorType?: string;
  clientStatus?: unknown;
  upstreamStatus?: unknown;
  streamError?: unknown;
  requestId?: unknown;
}

interface NotifierContext {
  db: PlatformDatabase;
  crypto?: CryptoSeam | null;
  log: NotifierLog;
  now: () => number;
  pending: Set<Promise<unknown>>;
  failures: Map<string, FailureEntry[]>;
  durationMs?: number;
}

/** catch 变量（unknown）的异常对象边界视图：只读取既有 name/message。 */
function errLike(err: unknown) {
  return err as { name?: unknown; message?: unknown } | null | undefined;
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

function recordDelivery(
  ctx: NotifierContext,
  {
    eventType,
    objectName,
    channel,
    result,
    reason,
  }: {
    eventType?: unknown;
    objectName?: unknown;
    channel?: DeliveryChannel | null;
    result: string;
    reason?: unknown;
    durationMs?: unknown;
  },
): void {
  try {
    ctx.db
      .prepare(
        `INSERT INTO notification_deliveries
           (created_at, event_type, object_name, channel_id, channel_name, result, reason, attempts, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        new Date(ctx.now()).toISOString(),
        String(eventType),
        clampText(objectName, 200),
        Number(channel?.id) || null,
        clampText(channel?.name || '', 100),
        String(result),
        clampText(reason || '', 200),
        1,
        Math.max(0, Math.round(Number(ctx.durationMs) || 0)),
      );
  } catch (err) {
    ctx.log.warn('通知投递记录写入失败', { name: errLike(err)?.name });
  }
}

async function deliverOnce(
  ctx: NotifierContext,
  channel: DeliveryChannel,
  payload: Record<string, unknown>,
): Promise<DeliveryResult> {
  const started = ctx.now();
  let result;
  try {
    result = await deliverOnceWithDeps(DELIVERY_DEPS, { channel, payload });
  } catch (err) {
    result = { ok: false, kind: 'network', status: 0, message: errText(errLike(err)) };
  }
  recordDelivery(ctx, {
    eventType: payload.eventType,
    objectName: payload.objectName,
    channel,
    result: result.ok ? 'sent' : 'failed',
    reason: result.ok ? '' : result.message,
    durationMs: ctx.now() - started,
  });
  return result;
}

function readEventState(ctx: NotifierContext, type: unknown, key: unknown): EventStateRow | null {
  try {
    return (
      (ctx.db
        .prepare('SELECT * FROM notification_event_state WHERE event_type = ? AND event_key = ?')
        .get(String(type), String(key)) as EventStateRow | undefined) || null
    );
  } catch {
    return null;
  }
}

function markEventDispatched(
  ctx: NotifierContext,
  type: string,
  key: string,
  objectName: unknown,
): void {
  ctx.db
    .prepare(
      `INSERT INTO notification_event_state
        (event_type, event_key, object_name, last_dispatched_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(event_type, event_key) DO UPDATE SET
         object_name = excluded.object_name,
         last_dispatched_at = excluded.last_dispatched_at`,
    )
    .run(type, key, clampText(objectName, 200), new Date(ctx.now()).toISOString());
}

/** 清理某事件类型的去重状态（对象恢复/同步成功后调用）；异常吞掉。 */
function clearEventState(ctx: NotifierContext, eventType: unknown, eventKey: unknown): void {
  try {
    ctx.db
      .prepare('DELETE FROM notification_event_state WHERE event_type = ? AND event_key = ?')
      .run(String(eventType), String(eventKey));
  } catch (err) {
    ctx.log.warn('通知事件状态清理失败', {
      eventType: String(eventType),
      name: errLike(err)?.name,
    });
  }
}

function listChannels(ctx: NotifierContext): DeliveryChannel[] {
  return (
    ctx.db
      .prepare('SELECT * FROM notification_channels ORDER BY id ASC')
      .all() as NotificationChannelRow[]
  ).map((row) => ({
    id: Number(row.id),
    name: row.name,
    type: row.type,
    enabled: Boolean(row.enabled),
    events: parseEvents(row.events),
    config: parseConfig(ctx.crypto, row),
  }));
}

function dispatch(
  ctx: NotifierContext,
  payload: NotifyPayload = {},
): { matched: number; queued: number; deduped?: boolean } {
  const {
    eventType,
    eventKey,
    objectName = '',
    title = '',
    message = '',
    onSettled = null,
  } = payload;
  const minIntervalMinutes = payload.minIntervalMinutes ?? 24 * 60;
  const type = String(eventType || '');
  const key = String(eventKey || '');
  if (!type || !key) return { matched: 0, queued: 0 };
  try {
    if (minIntervalMinutes > 0) {
      const state = readEventState(ctx, type, key);
      const last = Date.parse(String(state?.last_dispatched_at || ''));
      if (Number.isFinite(last) && ctx.now() - last < minIntervalMinutes * 60_000) {
        return { matched: 0, queued: 0, deduped: true };
      }
    }
    const channels = listChannels(ctx).filter(
      (channel) => channel.enabled && channel.config && channel.events.includes(type),
    );
    const body = {
      eventType: type,
      objectName: clampText(objectName, 200),
      title: clampText(title, 200),
      message: clampText(message, 4000),
    };
    const tasks = channels.map((channel) => deliverOnce(ctx, channel, body));
    for (const task of tasks) {
      ctx.pending.add(task);
      void task.finally(() => ctx.pending.delete(task));
    }
    if (channels.length) markEventDispatched(ctx, type, key, objectName);
    // 投递完成后才真正确认：全部失败时撤销事件去重状态，并通知调用方写入最终状态。
    const settled = Promise.allSettled(tasks).then((results) => {
      const delivered = results.some(
        (result) => result.status === 'fulfilled' && result.value?.ok === true,
      );
      if (!delivered) clearEventState(ctx, type, key);
      try {
        onSettled?.({ delivered, matched: channels.length, queued: channels.length });
      } catch (err) {
        ctx.log.warn('通知结果回调失败', { eventType: type, name: errLike(err)?.name });
      }
    });
    ctx.pending.add(settled);
    void settled.finally(() => ctx.pending.delete(settled));
    return { matched: channels.length, queued: channels.length };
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

function alertName(value: unknown): string {
  const text = String(value ?? '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > NAME_MAX ? `${text.slice(0, NAME_MAX - 1)}…` : text;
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

function pruneFailures(ctx: NotifierContext, now: number): void {
  for (const [key, list] of ctx.failures) {
    const kept = list.filter((item) => now - item.at < AI_FAILURE_WINDOW_MS);
    if (kept.length) ctx.failures.set(key, kept);
    else ctx.failures.delete(key);
  }
}

/** 全局上限：按各 key 最后活跃时间升序淘汰（同时间按 key 字典序），确定性。 */
function evictFailureKeys(ctx: NotifierContext, maxKeys: number): void {
  if (ctx.failures.size <= maxKeys) return;
  const ranked = [...ctx.failures.entries()]
    .map(([key, list]) => ({ key, lastAt: list[list.length - 1]?.at ?? 0 }))
    .sort((a, b) => a.lastAt - b.lastAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const item of ranked.slice(0, ctx.failures.size - maxKeys)) ctx.failures.delete(item.key);
}

function handleAiFailure(ctx: NotifierContext, failure: AiFailureInput = {}): void {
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
  dispatch(ctx, buildAlertPayload(failure, list));
}

function handle(
  ctx: NotifierContext,
  input: NotifyPayload & AiFailureInput = {},
): { matched: number; queued: number; deduped?: boolean } | void {
  if (input && typeof input === 'object' && typeof input.eventType === 'string') {
    return dispatch(ctx, input);
  }
  return handleAiFailure(ctx, input);
}

async function flush(ctx: NotifierContext, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (ctx.pending.size && Date.now() < deadline) {
    await Promise.race([...ctx.pending, new Promise<void>((resolve) => setTimeout(resolve, 50))]);
  }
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
  const ctx: NotifierContext = {
    db,
    crypto,
    log: moduleLogger(LOG),
    now: typeof clock === 'function' ? clock : () => Date.now(),
    pending: new Set<Promise<unknown>>(),
    failures: new Map<string, FailureEntry[]>(),
  };
  return {
    handle: (input: NotifyPayload & AiFailureInput) => handle(ctx, input),
    dispatch: (payload: NotifyPayload) => dispatch(ctx, payload),
    clearEventState: (eventType: unknown, eventKey: unknown) =>
      clearEventState(ctx, eventType, eventKey),
    deliverOnce: (channel: DeliveryChannel, payload: Record<string, unknown>) =>
      deliverOnce(ctx, channel, payload),
    flush: (timeoutMs?: number) => flush(ctx, timeoutMs),
    __test: {
      buildChannelRequest: (channel: DeliveryChannel, payload: Record<string, unknown>) =>
        buildChannelRequestWithDeps(DELIVERY_DEPS, channel, payload),
      failureKeyCount: () => ctx.failures.size,
      failureKeys: () => [...ctx.failures.keys()],
    },
  };
}
