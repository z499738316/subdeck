/*
 * B3b notifications 投递 seam 与测试文案。
 * 生产默认复用 modules/notifications/delivery 的纯投递链；测试注入
 * notificationDelivery 以证明 0 真实外网。响应/投递 reason 只含固定文案。
 */
import { deliverOnceWithDeps } from './delivery/deliver.js';
import { errorReason } from './delivery/errors.js';
import {
  BARK_LEVELS,
  NEW_CHANNEL_TYPES,
  clampText,
  isOfficialNotificationHost,
} from './channels.js';

export const TEST_NOTIFICATION_PAYLOAD = Object.freeze({
  eventType: 'test',
  objectName: '',
  title: '订阅控制台（Sub-Deck）· 测试通知',
  message: '这是一条来自订阅控制台（Sub-Deck）的测试通知。测试只尝试 1 次，最长 10 秒。',
});

const DELIVERY_DEPS = Object.freeze({
  NEW_CHANNEL_TYPES,
  BARK_LEVELS,
  clampText,
  isOfficialNotificationHost,
});

const URL_PATTERN = /https?:\/\/\S+/gi;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 投递 reason 脱敏

/** 投递失败原因脱敏：去 URL/控制字符、限长 200；不含上游响应体。 */
export function sanitizeReason(value, max = 200) {
  return String(value ?? '')
    .replace(URL_PATTERN, '[url]')
    .replace(CONTROL_PATTERN, ' ')
    .trim()
    .slice(0, max);
}

function successMessage(type) {
  return type === 'pushplus' ? '测试通知已提交至 PushPlus，请在微信中确认' : '测试通知已发送';
}

/**
 * 发送一次测试通知。delivery 为注入函数 (channel,payload)=>result；
 * 为空时使用生产投递链（单次尝试、逐跳 SSRF 校验、固定错误文案）。
 */
export async function sendTestNotification({
  delivery,
  channel,
  payload = TEST_NOTIFICATION_PAYLOAD,
}) {
  const started = Date.now();
  let result;
  if (typeof delivery === 'function') {
    result = await delivery(channel, payload);
  } else {
    result = await deliverOnceWithDeps(DELIVERY_DEPS, { channel, payload });
  }
  const ok = Boolean(result?.ok);
  const kind = String(result?.kind || '');
  const status = Number(result?.status) || 0;
  const errorKind = ok ? '' : kind || 'unknown';
  return {
    ok,
    kind,
    status,
    message: ok
      ? successMessage(channel.type)
      : `测试失败：${sanitizeReason(result?.message || errorReason(kind, { status }) || '发送失败')}`,
    errorKind,
    durationMs: Math.max(0, Date.now() - started),
  };
}
