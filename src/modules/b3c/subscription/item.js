/* 订阅体检 item 组装（01 §5.2；删除恒 false 的 rateLimit/runAllLimit）。 */
import {
  expireInfo,
  flowPercent,
  median,
  signatureOf,
  STATUS_LABELS,
  usedBytes,
} from './helpers.js';

function evaluateThreshold(check, settings, now) {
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
  if (expireHit) reasons.push(expire.expired ? '订阅已到期' : `订阅剩余 ${expire.daysLeft} 天到期`);
  return { flowHit, expireHit, any: flowHit || expireHit, reasons };
}

function itemState({ local, latestCheck, running, configChanged }) {
  let status = latestCheck?.status || 'unknown';
  if (local) status = 'local';
  else if (!latestCheck) status = 'unknown';
  else if (configChanged) status = 'unknown';
  let checkState = 'checked';
  if (local) checkState = 'local';
  else if (running) checkState = 'running';
  else if (!latestCheck) checkState = 'never';
  else if (configChanged) checkState = 'config_changed';
  else if (latestCheck.status === 'failed') checkState = 'failed';
  else if (latestCheck.status === 'unknown') checkState = 'unknown';
  return { status, checkState };
}

function trafficOf({ noFlow, latestCheck, lastOkCheck }) {
  return {
    noFlow,
    present: Boolean(lastOkCheck?.userinfoPresent),
    upload: lastOkCheck?.upload ?? null,
    download: lastOkCheck?.download ?? null,
    used: usedBytes(lastOkCheck),
    total: lastOkCheck?.total ?? null,
    percent: flowPercent(lastOkCheck),
    stale: Boolean(lastOkCheck && latestCheck && latestCheck.status !== 'ok'),
    sourceAt: lastOkCheck?.checkedAt || '',
  };
}

function ttfbOf({ latestCheck, lastOkCheck, ttfbRows }) {
  const values = ttfbRows.map((row) => Number(row.ttfb_ms)).filter((value) => value >= 0);
  const medianValue = median(values);
  const medianSource = lastOkCheck || latestCheck;
  return {
    recent:
      latestCheck && latestCheck.ttfbMs > 0 ? latestCheck.ttfbMs : lastOkCheck?.ttfbMs || null,
    median: medianValue,
    sampleCount: values.length,
    sampleLimit: 10,
    medianAt: medianSource?.checkedAt || '',
  };
}

/**
 * 组装一个订阅体检 item；所有键恒在，可空值为 null，未变更签名为 ''。
 */
function itemContext(input) {
  const {
    subscription,
    latest,
    lastOk,
    settings,
    engineReady,
    now,
    running,
    rowToCheck,
    recentOkRows,
  } = input;
  const name = subscription?.name || latest?.subscription_name || '';
  const displayName = subscription?.displayName || latest?.display_name || name;
  const source = subscription?.source || 'remote';
  const local = source === 'local';
  const noFlow = Boolean(subscription?.noFlow ?? latest?.no_flow);
  const host = latest?.host || subscription?.host || '';
  const currentSignature = subscription
    ? signatureOf({ url: subscription.url, ua: subscription.ua, noFlow: subscription.noFlow })
    : '';
  const configChanged = Boolean(
    engineReady && subscription && latest && currentSignature !== latest.config_signature,
  );
  const latestCheck = rowToCheck(latest);
  const lastOkCheck = rowToCheck(lastOk);
  const ttfbRows = recentOkRows(name, 10);
  const { status, checkState } = itemState({ local, latestCheck, running, configChanged });
  const threshold =
    configChanged || local
      ? { flowHit: false, expireHit: false, any: false, reasons: [] }
      : evaluateThreshold(lastOkCheck, settings, now);
  return {
    name,
    displayName,
    source,
    local,
    noFlow,
    host,
    configChanged,
    currentSignature,
    latestCheck,
    lastOkCheck,
    ttfbRows,
    status,
    checkState,
    threshold,
  };
}

export function buildSubscriptionItem(input) {
  const { subscription, engineReady, now, running, lastSuccessAt, subscriptionId } = input;
  const {
    name,
    displayName,
    source,
    local,
    noFlow,
    host,
    configChanged,
    currentSignature,
    latestCheck,
    lastOkCheck,
    ttfbRows,
    status,
    checkState,
    threshold,
  } = itemContext(input);
  return {
    subscriptionId,
    name,
    displayName,
    remark: subscription?.remark || '',
    source,
    host,
    enabled: subscription ? subscription.enabled !== false : true,
    multiAddress: subscription
      ? String(subscription.url || '')
          .split(/\r?\n/)
          .filter((line) => line.trim()).length > 1
      : false,
    noFlow,
    engineReady,
    running,
    status,
    statusLabel: local ? '本地' : configChanged ? '配置已变更' : STATUS_LABELS[status] || '未知',
    checkState,
    latest: latestCheck,
    lastSuccessAt,
    configChanged,
    currentSignature: configChanged ? currentSignature : '',
    ttfb: ttfbOf({ latestCheck, lastOkCheck, ttfbRows }),
    traffic: trafficOf({ noFlow, latestCheck, lastOkCheck }),
    expire: {
      ...expireInfo(lastOkCheck, now),
      stale: Boolean(lastOkCheck && latestCheck && latestCheck.status !== 'ok'),
      sourceAt: lastOkCheck?.checkedAt || '',
    },
    attention: threshold,
  };
}
