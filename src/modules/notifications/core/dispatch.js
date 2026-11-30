// 通知事件派发/请求构造/单次投递（S6-6b-1 自 src/notifications.js 搬入）。
import {
  clampText,
  isOfficialChannelHost,
  isOfficialNotificationHost,
  isSupportedType,
  nowIso,
  parseConfig,
  parseEvents,
} from './channel-utils.js';
import { NOTIFICATION_EVENTS } from './constants.js';
import { readEventState, recordDelivery } from './deliveries.js';
import { getChannelRow, listChannels } from './public-channel.js';
import {
  BARK_LEVELS,
  NEW_CHANNEL_TYPES,
  buildChannelRequestWithDeps,
  deliverOnceWithDeps,
  dispatchEventWithDeps,
  hasPendingDeliveryWork,
  sleep,
} from './shared-deps.js';

const NOTIFY_DELIVERY_DEPS = Object.freeze({
  BARK_LEVELS,
  NEW_CHANNEL_TYPES,
  NOTIFICATION_EVENTS,
  clampText,
  getChannelRow,
  isOfficialChannelHost,
  isOfficialNotificationHost,
  isSupportedType,
  listChannels,
  nowIso,
  parseConfig,
  parseEvents,
  readEventState,
  recordDelivery,
});

/**
 * 派发一个业务事件。同步返回，绝不等待网络、绝不向调用方抛错。
 * 返回 { matched, queued, deduped } 供调用方决定是否标记 24h 状态。
 */
export function dispatchEvent(payload = {}, options) {
  return dispatchEventWithDeps(NOTIFY_DELIVERY_DEPS, payload, options);
}

/** 等待队列清空（测试与优雅关闭使用）。 */
export async function waitForNotificationsIdle(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (hasPendingDeliveryWork() && Date.now() < deadline) {
    await sleep(10);
  }
  return !hasPendingDeliveryWork();
}

/** 三类渠道的请求构造；导出便于单元测试断言。 */
export function buildChannelRequest(channel, payload) {
  return buildChannelRequestWithDeps(NOTIFY_DELIVERY_DEPS, channel, payload);
}

/**
 * 发送一次通知。最多 5 次重定向，逐跳做 SSRF 校验；Webhook 跨源重定向
 * 丢弃自定义鉴权头；飞书/PushPlus/ntfy/Bark/Gotify 遇到跨源重定向直接失败，
 * 避免把 URL 或请求体中的 token 发到新 host；单次尝试 10s 超时；响应体最多读 64KB。
 */
export function deliverOnce(options) {
  return deliverOnceWithDeps(NOTIFY_DELIVERY_DEPS, options);
}
