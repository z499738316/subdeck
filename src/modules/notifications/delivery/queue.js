/*
 * 通知事件派发与有界投递队列（S4-15 自 src/notifications.js 原样移出）。
 * queue / pendingKeys / workerRunning 是投递域唯一单主状态；根门面的
 * cancelPendingNotifications / waitForNotificationsIdle 经 cancelQueuedDeliveries /
 * hasPendingDeliveryWork 操作同一状态，不复制第二份。
 * deps（clampText / nowIso / parseConfig / parseEvents / getChannelRow /
 * isSupportedType / listChannels / readEventState / recordDelivery /
 * NOTIFICATION_EVENTS 等）由根门面冻结注入；本文件不反向 import
 * src/notifications.js，也不引用 normalize/。
 */
import { db } from '../../../db.js';
import { readNotificationDedupeMinutes } from '../../../settings.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import { timing } from './timing.js';
import { sleep } from '../../../shared/async.js';
import { ERROR_MESSAGES, classifyFetchError, errorReason } from './errors.js';
import { MAX_TITLE_LENGTH, MAX_MESSAGE_LENGTH } from './request.js';
import { deliverOnceWithDeps } from './deliver.js';

const QUEUE_LIMIT = 200;
// 只记事件类型/渠道 id/去 URL 的错误信息，不记 webhook 地址与正文
const LOG_MODULE = 'notify';
const notifyLogger = moduleLogger(LOG_MODULE);

const queue = [];
const pendingKeys = new Set();
let workerRunning = false;

function recentDeliveryExists(deps, { channelId, eventType, objectName, windowMs }) {
  const { clampText } = deps;
  const cutoff = new Date(Date.now() - windowMs).toISOString();
  const row = db
    .prepare(
      `SELECT id FROM notification_deliveries
        WHERE channel_id = ? AND event_type = ? AND object_name = ?
          AND created_at >= ? AND result <> 'skipped'
        LIMIT 1`,
    )
    .get(Number(channelId), String(eventType), clampText(objectName, 200), cutoff);
  return Boolean(row);
}

function markEventDispatched(deps, eventType, eventKey, objectName) {
  const { clampText, nowIso } = deps;
  db.prepare(
    `INSERT INTO notification_event_state
      (event_type, event_key, object_name, last_dispatched_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(event_type, event_key) DO UPDATE SET
       object_name = excluded.object_name,
       last_dispatched_at = excluded.last_dispatched_at`,
  ).run(eventType, eventKey, clampText(objectName, 200), nowIso());
}

/** 单渠道入队：pending → 近期发送记录两层去重，命中记 skipped 不入队。 */
function enqueueChannelDelivery(deps, channel, payload, dedupeWindowMs, logger) {
  const { recordDelivery } = deps;
  const pendingKey = `${payload.eventType}|${payload.objectName}|${channel.id}`;
  if (pendingKeys.has(pendingKey)) {
    recordDelivery({
      eventType: payload.eventType,
      objectName: payload.objectName,
      channelId: channel.id,
      channelName: channel.name,
      result: 'skipped',
      reason: ERROR_MESSAGES.duplicate,
    });
    return false;
  }
  if (
    recentDeliveryExists(deps, {
      channelId: channel.id,
      eventType: payload.eventType,
      objectName: payload.objectName,
      windowMs: dedupeWindowMs,
    })
  ) {
    recordDelivery({
      eventType: payload.eventType,
      objectName: payload.objectName,
      channelId: channel.id,
      channelName: channel.name,
      result: 'skipped',
      reason: ERROR_MESSAGES.duplicate,
    });
    return false;
  }
  pendingKeys.add(pendingKey);
  const accepted = enqueueDelivery(deps, {
    channelId: channel.id,
    channelName: channel.name,
    payload,
    logger,
  });
  if (!accepted) {
    pendingKeys.delete(pendingKey);
    return false;
  }
  return true;
}

/**
 * 派发一个业务事件（S4-15 起实现移入本域；公共入口由根门面保持）。
 * 同步返回，绝不等待网络、绝不向调用方抛错。
 * 返回 { matched, queued, deduped } 供调用方决定是否标记 24h 状态。
 */
export function dispatchEventWithDeps(
  deps,
  {
    eventType,
    eventKey,
    objectName,
    title,
    message,
    minIntervalMinutes = 24 * 60,
    dedupeWindowMs: dedupeWindowOverride,
  } = {},
  { logger = notifyLogger } = {},
) {
  const { NOTIFICATION_EVENTS, clampText, listChannels, readEventState } = deps;
  const type = String(eventType || '');
  const key = String(eventKey || '');
  if (!NOTIFICATION_EVENTS.includes(type) || !key) {
    return { matched: 0, queued: 0, deduped: false };
  }
  try {
    if (minIntervalMinutes > 0) {
      const state = readEventState(type, key);
      if (state) {
        const last = Date.parse(state.last_dispatched_at) || 0;
        if (Date.now() - last < minIntervalMinutes * 60_000) {
          return { matched: 0, queued: 0, deduped: true };
        }
      }
    }

    const dedupeWindowMs =
      Number.isFinite(dedupeWindowOverride) && dedupeWindowOverride >= 0
        ? dedupeWindowOverride
        : readNotificationDedupeMinutes() * 60_000;
    const channels = listChannels().filter(
      (channel) => channel.enabled && channel.events.includes(type),
    );
    let queued = 0;
    for (const channel of channels) {
      const payload = {
        eventType: type,
        objectName: clampText(objectName, 200),
        title: clampText(title, MAX_TITLE_LENGTH),
        message: clampText(message, MAX_MESSAGE_LENGTH),
      };
      if (enqueueChannelDelivery(deps, channel, payload, dedupeWindowMs, logger)) queued += 1;
    }
    if (queued > 0) markEventDispatched(deps, type, key, objectName);
    return { matched: channels.length, queued, deduped: false };
  } catch (err) {
    moduleLogger(LOG_MODULE, logger).warn('事件入队失败', { eventType: type, error: errText(err) });
    return { matched: 0, queued: 0, deduped: false };
  }
}

function enqueueDelivery(deps, job) {
  const { recordDelivery } = deps;
  if (queue.length >= QUEUE_LIMIT) {
    recordDelivery({
      eventType: job.payload.eventType,
      objectName: job.payload.objectName,
      channelId: job.channelId,
      channelName: job.channelName,
      result: 'skipped',
      reason: ERROR_MESSAGES.queue_full,
    });
    return false;
  }
  queue.push(job);
  kickWorker(deps);
  return true;
}

function kickWorker(deps) {
  if (workerRunning) return;
  workerRunning = true;
  Promise.resolve()
    .then(() => drainQueue(deps))
    .catch((err) => notifyLogger.warn('队列处理失败', { error: errText(err) }))
    .finally(() => {
      workerRunning = false;
      if (queue.length) kickWorker(deps);
    });
}

async function drainQueue(deps) {
  while (queue.length) {
    const job = queue.shift();
    const pendingKey = `${job.payload.eventType}|${job.payload.objectName}|${job.channelId}`;
    try {
      await deliverEventJob(deps, job);
    } catch (err) {
      // deliverEventJob 内部已经记录；这里只兜底，绝不影响主流程。
      moduleLogger(LOG_MODULE, job.logger || notifyLogger).warn('发送任务异常', {
        eventType: job.payload.eventType,
        channelId: job.channelId,
        error: errText(err),
      });
    } finally {
      pendingKeys.delete(pendingKey);
    }
  }
}

/** 根门面 cancelPendingNotifications 的窄接口：清理尚未轮到的待发送任务。 */
export function cancelQueuedDeliveries(eventType, objectName) {
  const type = String(eventType);
  const object = String(objectName || '');
  for (let index = queue.length - 1; index >= 0; index -= 1) {
    const job = queue[index];
    if (job.payload.eventType === type && job.payload.objectName === object) {
      pendingKeys.delete(`${type}|${object}|${job.channelId}`);
      queue.splice(index, 1);
    }
  }
}

/** 根门面 waitForNotificationsIdle 的窄接口：队列是否仍有执行中或待执行任务。 */
export function hasPendingDeliveryWork() {
  return workerRunning || queue.length > 0;
}

async function deliverEventJob(deps, job) {
  const { getChannelRow, isSupportedType, parseEvents, recordDelivery } = deps;
  const row = getChannelRow(job.channelId);
  if (!row) {
    recordDelivery({
      ...job.payload,
      eventType: job.payload.eventType,
      objectName: job.payload.objectName,
      channelId: job.channelId,
      channelName: job.channelName,
      result: 'skipped',
      reason: ERROR_MESSAGES.deleted,
    });
    return;
  }
  // 防御性兜底：旧类型绝不发送，也不写新记录（避免降级行产生噪声）。
  if (!isSupportedType(row.type)) return;
  if (!row.enabled) {
    recordDelivery({
      eventType: job.payload.eventType,
      objectName: job.payload.objectName,
      channelId: row.id,
      channelName: row.name,
      result: 'skipped',
      reason: ERROR_MESSAGES.disabled,
    });
    return;
  }
  if (!parseEvents(row.events).includes(job.payload.eventType)) {
    recordDelivery({
      eventType: job.payload.eventType,
      objectName: job.payload.objectName,
      channelId: row.id,
      channelName: row.name,
      result: 'skipped',
      reason: ERROR_MESSAGES.not_subscribed,
    });
    return;
  }
  await deliverJobToChannel(deps, row, job);
}

async function deliverJobToChannel(deps, row, job) {
  const { parseConfig, recordDelivery } = deps;
  const config = parseConfig(row);
  if (!config) {
    recordDelivery({
      eventType: job.payload.eventType,
      objectName: job.payload.objectName,
      channelId: row.id,
      channelName: row.name,
      result: 'failed',
      reason: ERROR_MESSAGES.secret_unavailable,
    });
    return;
  }
  await deliverWithRetry(deps, {
    channel: {
      id: Number(row.id),
      name: row.name,
      type: row.type,
      config,
    },
    payload: job.payload,
  });
}

function isRetryable(result) {
  if (result?.retryable === true) return true;
  if (result?.retryable === false) return false;
  if (result?.kind === 'http_4xx') return result.status === 408 || result.status === 429;
  return ['timeout', 'connect', 'dns', 'tls', 'http_5xx'].includes(result?.kind);
}

async function deliverWithRetry(deps, { channel, payload }) {
  const { recordDelivery } = deps;
  const started = Date.now();
  const attemptsLimit = 1 + timing.retryDelaysMs.length;
  let last = { ok: false, kind: 'connect', status: 0, message: ERROR_MESSAGES.connect };
  let attempts = 0;
  for (let index = 0; index < attemptsLimit; index += 1) {
    attempts += 1;
    try {
      last = await deliverOnceWithDeps(deps, { channel, payload });
    } catch (err) {
      // 响应流中断等未归类异常也必须写入发送记录，不能静默丢失。
      const kind = classifyFetchError(err);
      last = { ok: false, kind, status: 0, message: errorReason(kind) };
    }
    if (last.ok) break;
    if (!isRetryable(last)) break;
    if (index < timing.retryDelaysMs.length) {
      await sleep(timing.retryDelaysMs[index]);
    }
  }
  recordDelivery({
    eventType: payload.eventType,
    objectName: payload.objectName,
    channelId: channel.id,
    channelName: channel.name,
    result: last.ok ? 'success' : 'failed',
    reason: last.ok ? '' : last.message || errorReason(last.kind, { status: last.status }),
    attempts,
    durationMs: Date.now() - started,
  });
  return last;
}
