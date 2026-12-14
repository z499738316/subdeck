/*
 * B3b notifications 投递 seam 与测试文案。
 * 生产默认复用 modules/notifications/delivery 的纯投递链；测试注入
 * notificationDelivery 以证明 0 真实外网。响应/投递 reason 只含固定文案。
 */
import { deliverOnceWithDeps } from './delivery/deliver.js';
import type { DeliveryResult } from './delivery/deliver.js';
import { errorReason } from './delivery/errors.js';
import { clampText } from './channels.js';
import type { NotificationChannel, NotificationPayload } from './delivery/request.js';
import { outboundFetch } from '../../../infra/outbound-http.js';
import { redactPatTokens } from '../../../shared/pat-redact.js';

export type TestDelivery = (
  channel: NotificationChannel,
  payload: NotificationPayload,
) => Partial<DeliveryResult> | Promise<Partial<DeliveryResult>>;

export interface TestNotificationInput {
  delivery?: TestDelivery | null;
  channel: NotificationChannel;
  payload?: NotificationPayload;
}

export interface TestNotificationResult {
  ok: boolean;
  kind: string;
  status: number;
  message: string;
  errorKind: string;
  durationMs: number;
}

export const TEST_NOTIFICATION_PAYLOAD: NotificationPayload = Object.freeze({
  eventType: 'test',
  objectName: '',
  title: '订阅控制台（Sub-Deck）· 测试通知',
  message: '这是一条来自订阅控制台（Sub-Deck）的测试通知。测试只尝试 1 次，最长 10 秒。',
});

const DELIVERY_DEPS = Object.freeze({ clampText, fetchImpl: outboundFetch });

const URL_PATTERN = /https?:\/\/\S+/gi;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 投递 reason 脱敏

/** 投递失败原因脱敏：去 URL/控制字符、裸 PAT、限长 200；不含上游响应体。 */
export function sanitizeReason(value: unknown, max = 200): string {
  return redactPatTokens(String(value ?? ''))
    .replace(URL_PATTERN, '[url]')
    .replace(CONTROL_PATTERN, ' ')
    .trim()
    .slice(0, max);
}

function successMessage(): string {
  return '测试通知已发送';
}

/**
 * 发送一次测试通知。delivery 为注入函数 (channel,payload)=>result；
 * 为空时使用生产投递链（单次尝试、逐跳 SSRF 校验、固定错误文案）。
 */
export async function sendTestNotification({
  delivery,
  channel,
  payload = TEST_NOTIFICATION_PAYLOAD,
}: TestNotificationInput): Promise<TestNotificationResult> {
  const started = Date.now();
  let result: Partial<DeliveryResult>;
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
      ? successMessage()
      : `测试失败：${sanitizeReason(result?.message || errorReason(kind, { status }) || '发送失败')}`,
    errorKind,
    durationMs: Math.max(0, Date.now() - started),
  };
}
