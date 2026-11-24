/**
 * 订阅体检看板/详情（S6-4 自 src/subscription-checks.js 移出，owner=src/subscription-checks.js）。
 *
 * 只经 createSubscriptionOverview(deps) 注入业务依赖；db 仅用于 autoState 的最近一次
 * 自动体检查询，其余行查询走 rows 域注入。getSubscriptionCheckOverview/
 * getSubscriptionCheckDetail 按原求值顺序、异常语义与返回键序分段，主函数名保留。
 */
import { db } from '../../../db.js';

let getSetting;
let readCheckSettings;
let listSubscriptionDetails;
let buildItem;
let activeNames;
let latestActiveRun;
let publicRunState;
let runAllLimitState;
let HttpError;
let signatureOf;
let hostOf;
let firstUrlLine;
let AUTO_INITIAL_DELAY_MS;
let LAST_AUTO_KEY;
let latestRowsByName;
let latestOkRowsByName;
let latestAnyCheckAt;
let latestRow;
let latestOkRow;
let rowToCheck;
let recentCheckRows;

export function createSubscriptionOverview(deps) {
  ({
    getSetting,
    readCheckSettings,
    listSubscriptionDetails,
    buildItem,
    activeNames,
    latestActiveRun,
    publicRunState,
    runAllLimitState,
    HttpError,
    signatureOf,
    hostOf,
    firstUrlLine,
    AUTO_INITIAL_DELAY_MS,
    LAST_AUTO_KEY,
    latestRowsByName,
    latestOkRowsByName,
    latestAnyCheckAt,
    latestRow,
    latestOkRow,
    rowToCheck,
    recentCheckRows,
  } = deps);
  return { getSubscriptionCheckOverview, getSubscriptionCheckDetail };
}

function autoState(settings, now) {
  const stored = String(getSetting(LAST_AUTO_KEY, '') || '');
  const row = db
    .prepare(
      `SELECT checked_at FROM subscription_checks
        WHERE trigger = 'auto' ORDER BY id DESC LIMIT 1`,
    )
    .get();
  const last = Math.max(Date.parse(stored) || 0, Date.parse(row?.checked_at || '') || 0);
  const intervalMs = settings.intervalHours * 3600_000;
  return {
    enabled: settings.autoEnabled,
    intervalHours: settings.intervalHours,
    lastRunAt: last ? new Date(last).toISOString() : '',
    nextRunAt: settings.autoEnabled && last ? new Date(last + intervalMs).toISOString() : '',
    dueInSeconds: settings.autoEnabled
      ? last
        ? Math.max(0, Math.ceil((last + intervalMs - now) / 1000))
        : AUTO_INITIAL_DELAY_MS / 1000
      : null,
  };
}

function overviewItems(context) {
  const { engineReady, subscriptions, latestMap, okMap, lastSuccessMap, settings, now } = context;
  if (engineReady) {
    return subscriptions.map((subscription) => {
      const latest = latestMap.get(subscription.name) || null;
      const lastOk = okMap.get(subscription.name) || null;
      return buildItem({
        subscription,
        latest,
        lastOk,
        settings,
        engineReady: true,
        now,
        running: activeNames.has(subscription.name),
        lastSuccessAt: lastSuccessMap.get(subscription.name) || '',
      });
    });
  }
  // 引擎不可用时按历史记录列出，保证失败/历史不清空。
  return latestRowsByName().map((latest) => {
    const name = latest.subscription_name;
    return buildItem({
      subscription: {
        name,
        displayName: latest.display_name,
        source: 'remote',
        url: '',
        ua: '',
        noFlow: Boolean(latest.no_flow),
        enabled: true,
      },
      latest,
      lastOk: okMap.get(name) || null,
      settings,
      engineReady: false,
      now,
      running: activeNames.has(name),
      lastSuccessAt: lastSuccessMap.get(name) || '',
    });
  });
}

// 6 个对外计数（总数/正常/失败/流量预警/即将到期/未体检）+ 既有字段全部保留，
// 前端旧版本读 summary.attention 仍可用；新字段仅附加，不改旧口径。
function overviewSummary(items) {
  const summary = {
    total: items.length,
    ok: 0,
    failed: 0,
    unknown: 0,
    local: 0,
    attention: 0,
    flowWarn: 0,
    expireWarn: 0,
    never: 0,
    configChanged: 0,
    running: 0,
  };
  for (const item of items) {
    if (item.status === 'local') summary.local += 1;
    else if (item.status === 'ok') summary.ok += 1;
    else if (item.status === 'failed') summary.failed += 1;
    else summary.unknown += 1;
    if (item.attention.any) summary.attention += 1;
    if (item.attention.flowHit) summary.flowWarn += 1;
    if (item.attention.expireHit) summary.expireWarn += 1;
    if (item.checkState === 'never') summary.never += 1;
    if (item.checkState === 'config_changed') summary.configChanged += 1;
    if (item.running) summary.running += 1;
  }
  return summary;
}

/**
 * 体检看板数据。引擎不可用时回退到最近一次落库结果，页面仍可查看历史。
 */
export async function getSubscriptionCheckOverview({ now = Date.now() } = {}) {
  const settings = readCheckSettings();
  let subscriptions = [];
  let engineReady = true;
  try {
    subscriptions = await listSubscriptionDetails();
  } catch {
    engineReady = false;
  }

  const latestMap = new Map(latestRowsByName().map((row) => [row.subscription_name, row]));
  const okMap = latestOkRowsByName();
  const lastSuccessMap = new Map();
  for (const [name, row] of okMap) lastSuccessMap.set(name, row.checked_at);

  const items = overviewItems({
    engineReady,
    subscriptions,
    latestMap,
    okMap,
    lastSuccessMap,
    settings,
    now,
  });
  const summary = overviewSummary(items);

  return {
    engineReady,
    items,
    summary,
    lastCheckedAt: latestAnyCheckAt(),
    settings: {
      autoEnabled: settings.autoEnabled,
      intervalHours: settings.intervalHours,
      flowThreshold: settings.flowThreshold,
      expireDays: settings.expireDays,
    },
    auto: autoState(settings, now),
    runAllLimit: runAllLimitState(now),
    activeRun: publicRunState(latestActiveRun()),
    generatedAt: new Date(now).toISOString(),
  };
}

async function resolveDetailSubscription(key) {
  let subscription = null;
  let engineReady = true;
  try {
    const list = await listSubscriptionDetails();
    subscription = list.find((item) => item.name === key) || null;
    if (!subscription) throw new HttpError(404, `订阅「${key}」不存在`);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) throw err;
    engineReady = false;
  }
  return { subscription, engineReady };
}

function detailItem(item, subscription, lastOk) {
  return {
    ...item,
    multiAddress: subscription
      ? String(subscription.url || '')
          .split(/\r?\n/)
          .filter((line) => line.trim()).length > 1
      : item.multiAddress,
    firstHost: hostOf(firstUrlLine(subscription?.url || '')),
    htmlWarning: Boolean(
      lastOk?.status === 'ok' &&
      String(lastOk?.content_type || '')
        .toLowerCase()
        .includes('text/html'),
    ),
  };
}

function detailHistory(rows, engineReady, currentSignature) {
  return rows.map((row) => ({
    ...rowToCheck(row),
    configChanged: Boolean(
      engineReady && currentSignature && row.config_signature !== currentSignature,
    ),
  }));
}

/** 最近 10 条历史与当前订阅配置，供详情抽屉使用。 */
export async function getSubscriptionCheckDetail(name, { now = Date.now() } = {}) {
  const key = String(name || '').trim();
  if (!key) throw new HttpError(400, '订阅名称不能为空');
  const settings = readCheckSettings();
  const { subscription, engineReady } = await resolveDetailSubscription(key);

  const latest = latestRow(key);
  if (!subscription && !latest) {
    throw new HttpError(404, `订阅「${key}」不存在`);
  }
  const lastOk = latestOkRow(key);
  const item = buildItem({
    subscription: subscription || {
      name: key,
      displayName: latest?.display_name || key,
      source: 'remote',
      url: '',
      ua: '',
      noFlow: Boolean(latest?.no_flow),
      enabled: true,
    },
    latest,
    lastOk,
    settings,
    engineReady,
    now,
    running: activeNames.has(key),
    lastSuccessAt: lastOk?.checked_at || '',
  });
  const historyRows = recentCheckRows(key);
  const currentSignature = subscription
    ? signatureOf({
        url: subscription.url,
        ua: subscription.ua,
        noFlow: subscription.noFlow,
      })
    : '';

  return {
    engineReady,
    item: detailItem(item, subscription, lastOk),
    history: detailHistory(historyRows, engineReady, currentSignature),
    settings: {
      flowThreshold: settings.flowThreshold,
      expireDays: settings.expireDays,
      autoEnabled: settings.autoEnabled,
      intervalHours: settings.intervalHours,
    },
    hint: '正常只代表可拉取，不代表节点可用。',
  };
}
