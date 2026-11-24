import { moduleLogger } from '../../../infra/logger.js';
import { dispatchEvent } from '../../../notifications.js';
import { readCheckSettings } from '../../../settings.js';
import { expireInfo, flowPercent, usedBytes } from './helpers.js';
import { errorKindLabel, statusLabel } from './labels.js';

/*
 * 订阅体检阈值与提醒（S6-6b-2 自 src/subscription-checks.js 移出）。
 * 阈值判定字段/文案与 base 逐字一致；提醒只入队派发，不阻塞体检、不改体检结果。
 */

export function evaluateThreshold(check, settings = readCheckSettings(), now = Date.now()) {
  const empty = { flowHit: false, expireHit: false, any: false, reasons: [] };
  if (!check || check.status !== 'ok' || check.noFlow) return empty;
  const percent = flowPercent(check);
  const expire = expireInfo(check, now);
  const flowHit = percent !== null && percent >= settings.flowThreshold;
  const expireHit =
    expire.known &&
    !expire.noExpiry &&
    (expire.expired || (expire.daysLeft !== null && expire.daysLeft <= settings.expireDays));
  const reasons = [];
  if (flowHit) reasons.push(`流量已用 ${percent.toFixed(1)}%`);
  if (expireHit) {
    reasons.push(expire.expired ? '订阅已到期' : `订阅剩余 ${expire.daysLeft} 天到期`);
  }
  return { flowHit, expireHit, any: flowHit || expireHit, reasons };
}

// 体检/调度/派发日志只记 runId/计数/去 URL 的错误信息
const LOG_MODULE = 'subscription-check';
const notifyLogger = moduleLogger(LOG_MODULE);

function notifyThreshold(name, displayName, check) {
  const settings = readCheckSettings();
  const threshold = evaluateThreshold(check, settings);
  if (!threshold.any) return;
  const parts = [];
  if (threshold.flowHit) {
    const used = usedBytes(check);
    const percent = flowPercent(check);
    parts.push(`流量已用 ${percent.toFixed(1)}%`);
    if (used !== null && check.total) {
      parts.push(`（${used}/${check.total} 字节）`);
    }
  }
  if (threshold.expireHit) {
    const expire = expireInfo(check, Date.now());
    parts.push(expire.expired ? '订阅已到期' : `订阅剩余 ${expire.daysLeft} 天到期`);
  }
  dispatchEvent({
    eventType: 'subscription_threshold',
    eventKey: name,
    objectName: name,
    title: `订阅需关注：${displayName || name}`,
    message: `订阅「${displayName || name}」${parts.join('，')}。请及时处理。`,
  });
}

export { LOG_MODULE, errorKindLabel, notifyLogger, notifyThreshold, statusLabel };
