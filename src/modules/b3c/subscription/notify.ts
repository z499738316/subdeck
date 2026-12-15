/*
 * 订阅体检阈值通知（3.0 注入版）：判定公式与文案逐字对齐 2.x settings/threshold。
 * 只在 status=ok 且 !noFlow 的检查后调用；命中阈值才入队派发（默认 24h 去重），
 * 派发异常吞掉，不影响体检结果。
 */
import { readCheckSettings } from '../settings.js';
import { expireInfo, flowPercent, usedBytes } from './helpers.js';
import type { ExpireInfo, SubscriptionCheckLike } from './helpers.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { SubscriptionProbeOutcome } from './probe.js';

export interface SubscriptionThresholdHit {
  check: SubscriptionCheckLike;
  percent: number | null;
  expire: ExpireInfo;
  flowHit: boolean;
  expireHit: boolean;
}

/** 判定本次订阅检查是否命中流量/到期阈值；未命中返回 null。 */
export function evaluateSubscriptionThreshold(
  probe: SubscriptionProbeOutcome,
  settings: { flowThreshold?: unknown; expireDays?: unknown },
  now = Date.now(),
): SubscriptionThresholdHit | null {
  if (!probe || probe.status !== 'ok' || probe.noFlow) return null;
  const check: SubscriptionCheckLike = {
    status: 'ok',
    noFlow: false,
    upload: probe.userinfo?.upload,
    download: probe.userinfo?.download,
    total: probe.userinfo?.total,
    expire: probe.userinfo?.expire,
  };
  const percent = flowPercent(check);
  const expire = expireInfo(check, now);
  const flowHit = percent !== null && percent >= Number(settings.flowThreshold);
  const expireHit =
    expire.known &&
    !expire.noExpiry &&
    (expire.expired ||
      (expire.daysLeft !== null && expire.daysLeft <= Number(settings.expireDays)));
  return flowHit || expireHit ? { check, percent, expire, flowHit, expireHit } : null;
}

/** 组装派发 payload；只含订阅显示名/百分比/剩余天数，不含订阅地址。 */
export function buildSubscriptionThresholdPayload(
  entry: { name?: unknown; displayName?: unknown },
  hit: SubscriptionThresholdHit,
): {
  eventType: string;
  eventKey: string;
  objectName: string;
  title: string;
  message: string;
  minIntervalMinutes: number;
} {
  const name = String(entry.name || '');
  const displayName = String(entry.displayName || name);
  const parts: string[] = [];
  if (hit.flowHit) {
    // flowHit 只在 percent !== null 时成立（evaluateSubscriptionThreshold 构造保证）。
    if (hit.percent !== null) parts.push(`流量已用 ${hit.percent.toFixed(1)}%`);
    const used = usedBytes(hit.check);
    if (used !== null && hit.check.total) parts.push(`（${used}/${hit.check.total} 字节）`);
  }
  if (hit.expireHit) {
    parts.push(hit.expire.expired ? '订阅已到期' : `订阅剩余 ${hit.expire.daysLeft} 天到期`);
  }
  return {
    eventType: 'subscription_threshold',
    eventKey: name,
    objectName: name,
    title: `订阅需关注：${displayName}`,
    message: `订阅「${displayName}」${parts.join('，')}。请及时处理。`,
    minIntervalMinutes: 24 * 60,
  };
}

/** 体检成功后调用：读设置、判定、派发；任何异常不影响体检结果。 */
export function notifySubscriptionThreshold({
  db,
  dispatch,
  entry,
  probe,
  now = Date.now(),
}: {
  db: PlatformDatabase;
  dispatch?: ((payload: { [key: string]: unknown }) => unknown) | null;
  entry: { name?: unknown; displayName?: unknown };
  probe: SubscriptionProbeOutcome;
  now?: number;
}): unknown {
  try {
    if (typeof dispatch !== 'function') return null;
    const hit = evaluateSubscriptionThreshold(probe, readCheckSettings(db), now);
    if (!hit) return null;
    const payload = buildSubscriptionThresholdPayload(entry, hit);
    return dispatch(payload);
  } catch {
    return null;
  }
}
