import { getSetting, setSetting } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { CHECK_INTERVAL_HOURS, readCheckSettings } from '../../../settings.js';
import { listSubscriptionDetails } from '../../../substore.js';
import {
  AUTO_INITIAL_DELAY_MS,
  AUTO_TICK_MS,
  CONCURRENCY,
  DEFAULT_SUBSCRIPTION_UA,
  HISTORY_DAYS,
  HISTORY_LIMIT,
  LAST_AUTO_KEY,
  MANUAL_COOLDOWN_MS,
  PROBE_TIMEOUT_MS,
  RUN_ALL_BUDGET_MS,
  RUN_STATE_TTL_MS,
} from './constants.js';
import {
  expireInfo,
  firstUrlLine,
  flowPercent,
  hostOf,
  nowIso,
  sanitizeUserAgent,
  signatureOf,
  usedBytes,
} from './helpers.js';
import { buildItem } from './item.js';
import { errorKindLabel, statusLabel } from './labels.js';
import { createSubscriptionOverview } from './overview.js';
import { createSubscriptionRows } from './rows.js';
import {
  createSubscriptionRunDomain,
  parseSubscriptionUserInfo,
  probeSubscriptionUrlWithDeps,
} from './shared-deps.js';
import { LOG_MODULE, notifyLogger, notifyThreshold } from './threshold.js';

/*
 * 订阅体检行/运行/看板域接线（S6-6b-2 自 src/subscription-checks.js 移出）。
 * 只探测「代理订阅」首个远程地址，复用 assertSafeUrl 逐跳 SSRF 校验；手动与自动
 * 共用同一执行器，进程内保证同一订阅不并发；通知派发只入队，不阻塞体检。
 * 工厂初始化顺序冻结：rows → run → overview；probeDeps 为唯一探测依赖。
 */

const rows = createSubscriptionRows(
  Object.freeze({
    nowIso,
    statusLabel,
    errorKindLabel,
    HISTORY_LIMIT,
    HISTORY_DAYS,
  }),
);
const {
  insertCheckRow,
  rowToCheck,
  latestRow,
  latestOkRow,
  recentOkRows,
  latestRowsByName,
  latestOkRowsByName,
  latestAnyCheckAt,
  recentCheckRows,
} = rows;

const itemDeps = Object.freeze({ rowToCheck, recentOkRows });
const buildItemWithDeps = (input) => buildItem(input, itemDeps);

function probeSubscriptionUrl(url, options = {}) {
  return probeSubscriptionUrlWithDeps(probeDeps, url, options);
}

export { probeSubscriptionUrl };

/* ------------------------------------------------------------------ */
/* 概览 / 详情                                                         */
/* ------------------------------------------------------------------ */

/** 手动体检不限频；保留该字段让概览响应形状稳定，不再读 5 分钟冷却设置。 */
export function runAllLimitState() {
  return {
    limited: false,
    retryAfterSeconds: 0,
    nextAllowedAt: '',
    lastRunAt: '',
  };
}

const runDomain = createSubscriptionRunDomain(
  Object.freeze({
    nowIso,
    firstUrlLine,
    hostOf,
    signatureOf,
    insertCheckRow,
    latestRowsByName,
    readCheckSettings,
    listSubscriptionDetails,
    getSetting,
    setSetting,
    probeSubscriptionUrl,
    parseSubscriptionUserInfo,
    rowToCheck,
    notifyThreshold,
    notifyLogger,
    LOG_MODULE,
    CHECK_INTERVAL_HOURS,
    PROBE_TIMEOUT_MS,
    RUN_ALL_BUDGET_MS,
    AUTO_INITIAL_DELAY_MS,
    AUTO_TICK_MS,
    CONCURRENCY,
    RUN_STATE_TTL_MS,
    LAST_AUTO_KEY,
    runAllLimitState,
  }),
);
const { activeNames, latestActiveRun, publicRunState } = runDomain;
export const {
  runSubscriptionCheck,
  startRunAll,
  getRun,
  purgeSubscriptionCheckData,
  renameSubscriptionCheckData,
  startSubscriptionChecks,
  stopSubscriptionChecks,
  runAutoTickForTest,
} = runDomain;

const overviewDomain = createSubscriptionOverview(
  Object.freeze({
    getSetting,
    readCheckSettings,
    listSubscriptionDetails,
    buildItem: buildItemWithDeps,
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
  }),
);
export const { getSubscriptionCheckOverview, getSubscriptionCheckDetail } = overviewDomain;

const probeDeps = Object.freeze({
  firstUrlLine,
  hostOf,
  sanitizeUserAgent,
  DEFAULT_SUBSCRIPTION_UA,
  PROBE_TIMEOUT_MS,
});

export const __test = {
  CONCURRENCY,
  MANUAL_COOLDOWN_MS,
  RUN_ALL_BUDGET_MS,
  HISTORY_LIMIT,
  HISTORY_DAYS,
  CHECK_INTERVAL_HOURS,
  signatureOf,
  flowPercent,
  usedBytes,
  expireInfo,
};
