import { MANUAL_COOLDOWN_MS } from './constants.js';
import { expireInfo, flowPercent, median, signatureOf, usedBytes } from './helpers.js';
import { statusLabel } from './labels.js';
import { evaluateThreshold } from './threshold.js';

/*
 * 订阅体检条目组装（S6-6b-2 自 src/subscription-checks.js 移出）。
 * base buildItem#0 113 行分段为 context/流量/到期/阈值/TTFB/状态/限频 + 返回组装，
 * 求值顺序与返回键序不变（DB 读取仅 latestManualCheckAt 与 recentOkRows，顺序保持）。
 */

function buildItemContext(input, deps) {
  const { rowToCheck, recentOkRows } = deps;
  const { subscription, latest, lastOk, settings, engineReady, now, running, lastSuccessAt } =
    input;
  const name = subscription?.name || latest?.subscription_name || '';
  const displayName = subscription?.displayName || latest?.display_name || name;
  const source = subscription?.source || 'remote';
  const local = source === 'local';
  const noFlow = Boolean(subscription?.noFlow ?? latest?.no_flow);
  const host = latest?.host || subscription?.host || '';
  const currentSignature = subscription
    ? signatureOf({
        url: subscription.url,
        ua: subscription.ua,
        noFlow: subscription.noFlow,
      })
    : '';
  const configChanged = Boolean(
    engineReady && subscription && latest && currentSignature !== latest.config_signature,
  );
  const latestCheck = rowToCheck(latest);
  const lastOkCheck = rowToCheck(lastOk);

  const ttfbRows = recentOkRows(name, 10);
  const medianTtfb = median(ttfbRows.map((row) => Number(row.ttfb_ms)).filter((v) => v >= 0));
  const medianSource = lastOkCheck || latestCheck;

  return {
    subscription,
    latest,
    lastOk,
    settings,
    engineReady,
    now,
    running,
    lastSuccessAt,
    name,
    displayName,
    source,
    local,
    noFlow,
    host,
    currentSignature,
    configChanged,
    latestCheck,
    lastOkCheck,
    ttfbRows,
    medianTtfb,
    medianSource,
  };
}

function buildItemTraffic(ctx) {
  const { noFlow, lastOkCheck, latest } = ctx;
  return {
    noFlow,
    present: Boolean(lastOkCheck?.userinfoPresent),
    upload: lastOkCheck?.upload ?? null,
    download: lastOkCheck?.download ?? null,
    used: usedBytes(lastOkCheck),
    total: lastOkCheck?.total ?? null,
    percent: flowPercent(lastOkCheck),
    stale: Boolean(lastOkCheck && latest && latest.status !== 'ok'),
    sourceAt: lastOkCheck?.checkedAt || '',
  };
}

function buildItemExpire(ctx) {
  const { lastOkCheck, latest, now } = ctx;
  return {
    ...expireInfo(lastOkCheck, now),
    stale: Boolean(lastOkCheck && latest && latest.status !== 'ok'),
    sourceAt: lastOkCheck?.checkedAt || '',
  };
}

function buildItemThreshold(ctx) {
  const { configChanged, local, lastOkCheck, settings, now } = ctx;
  return configChanged || local
    ? { flowHit: false, expireHit: false, any: false, reasons: [] }
    : evaluateThreshold(lastOkCheck, settings, now);
}

function buildItemTtfb(ctx) {
  const { latestCheck, lastOkCheck, medianTtfb, ttfbRows, medianSource } = ctx;
  return {
    recent:
      latestCheck && latestCheck.ttfbMs > 0 ? latestCheck.ttfbMs : lastOkCheck?.ttfbMs || null,
    median: medianTtfb,
    sampleCount: ttfbRows.length,
    sampleLimit: 10,
    medianAt: medianSource?.checkedAt || '',
  };
}

function buildItemState(ctx) {
  const { local, latestCheck, running, configChanged } = ctx;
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

function buildItemRateLimit(name, now, deps) {
  const manualAt = deps.latestManualCheckAt(name);
  const manualRemainingMs = manualAt ? MANUAL_COOLDOWN_MS - (now - Date.parse(manualAt)) : 0;
  return {
    limited: manualRemainingMs > 0,
    retryAfterSeconds: manualRemainingMs > 0 ? Math.ceil(manualRemainingMs / 1000) : 0,
    nextAllowedAt:
      manualRemainingMs > 0
        ? new Date(Date.parse(manualAt) + MANUAL_COOLDOWN_MS).toISOString()
        : '',
  };
}

function assembleItem(ctx, parts) {
  const {
    name,
    displayName,
    subscription,
    source,
    host,
    noFlow,
    engineReady,
    running,
    local,
    configChanged,
    latestCheck,
    lastSuccessAt,
  } = ctx;
  const { status, checkState, ttfb, traffic, expire, threshold, rateLimit } = parts;
  return {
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
    statusLabel: local ? '本地' : configChanged ? '配置已变更' : statusLabel(status),
    checkState,
    latest: latestCheck,
    lastSuccessAt,
    configChanged,
    currentSignature: configChanged ? '' : undefined,
    ttfb,
    traffic,
    expire,
    attention: threshold,
    rateLimit,
  };
}

function buildItem(input, deps) {
  const ctx = buildItemContext(input, deps);
  const traffic = buildItemTraffic(ctx);
  const expire = buildItemExpire(ctx);
  const threshold = buildItemThreshold(ctx);
  const ttfb = buildItemTtfb(ctx);
  const { status, checkState } = buildItemState(ctx);
  const rateLimit = buildItemRateLimit(ctx.name, input.now, deps);
  return assembleItem(ctx, { status, checkState, ttfb, traffic, expire, threshold, rateLimit });
}

export { buildItem };
