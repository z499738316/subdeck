import { moduleLogger } from '../../../infra/logger.js';
import {
  analyzeBookSourceTarget,
  analyzeL1,
  analyzeL2,
  detectBookSourceChallenge,
  parseBookSourceUserAgent,
} from './analyze.js';
import {
  BOOK_SOURCE_CHECK_MAX_REQUESTS,
  BOOK_SOURCE_CHECK_MAX_SOURCES,
  DEFAULT_BOOK_SOURCE_UA,
} from './constants.js';
import {
  insertCheckRow,
  latestRows,
  latestSingleRows,
  rowIsExpired,
  rowToCheck,
  summarizeBookSourceHealthForUrls,
} from './health.js';
import { clampText, hashOf, isRetryable, isoFrom, nowIso, safeHost } from './helpers.js';
import { reasonLabel, statusLabel } from './labels.js';
import {
  createBookSourceAutoDomain,
  createBookSourceDetailDomain,
  createBookSourceExportDomain,
  createBookSourceFetch,
  createBookSourceMaintenanceDomain,
  createBookSourceOverviewDomain,
  createBookSourceRunDomain,
  sleep,
} from './shared-deps.js';
import {
  getTiming,
  resetBookSourceCheckTimingForTest,
  setBookSourceCheckTimingForTest,
} from './timing.js';
import { buildBookSourceUniverse } from './universe.js';

/*
 * 书源体检域接线（S6-6b-2 自 src/book-source-checks.js 移出）。
 * 初始化顺序冻结（S6-1）：maintenance → fetch → run → overview → detail → export → auto。
 * 跨域能力只经本文件最小集合注入；七个私有目录不 import 根/兄弟目录/fetch/run。
 */

// 批次/派发日志只记 runId/计数/去 URL 的错误信息，防路径 token 入日志；错误摘要额外把控制字符换空格
const LOG_MODULE = 'book-source-check';
const checkLogger = moduleLogger(LOG_MODULE);

const { purgeBookSourceCheckData, markInterruptedBookSourceRuns } =
  createBookSourceMaintenanceDomain({ isoFrom });

const FETCH_DEPS = Object.freeze({
  safeHost,
  detectBookSourceChallenge,
  getTiming,
});
const { fetchWithRedirects } = createBookSourceFetch(FETCH_DEPS);

// run 域不 import fetch/ 私有目录、不反向 import 根门面：fetchWithRedirects/sleep
// 与共享 helper、单例活引用统一经 RUN_DEPS 注入（S4-7 冻结 deps 模式）。
const RUN_DEPS = Object.freeze({
  safeHost,
  isRetryable,
  nowIso,
  isoFrom,
  clampText,
  statusLabel,
  analyzeBookSourceTarget,
  parseBookSourceUserAgent,
  DEFAULT_BOOK_SOURCE_UA,
  BOOK_SOURCE_CHECK_MAX_SOURCES,
  BOOK_SOURCE_CHECK_MAX_REQUESTS,
  buildBookSourceUniverse,
  insertCheckRow,
  latestRows,
  purgeBookSourceCheckData,
  rowToCheck,
  getTiming,
  LOG_MODULE,
  checkLogger,
  fetchWithRedirects,
  sleep,
});
const {
  probeBookSourceUrl,
  probeBookSourceEntry,
  combineBookSourceProbes,
  shouldNotifyBookSourceRun,
  buildBookSourceNotification,
  runLimitState,
  singleLimitState,
  finalizeSourceTimeout,
  notifyCompletedRun,
  latestMap,
  estimateBookSourceCheckScope,
  startBookSourceCheckRun,
  getBookSourceCheckRun,
  cancelBookSourceCheckRun,
  runSingleBookSourceCheck,
  getActiveRunState,
  publicRun,
  parseJsonArray,
  activeRuns,
} = createBookSourceRunDomain(RUN_DEPS);

export {
  probeBookSourceUrl,
  probeBookSourceEntry,
  combineBookSourceProbes,
  buildBookSourceNotification,
  estimateBookSourceCheckScope,
  startBookSourceCheckRun,
  getBookSourceCheckRun,
  cancelBookSourceCheckRun,
  runSingleBookSourceCheck,
};

const { getBookSourceCheckOverview, itemFromEntry } = createBookSourceOverviewDomain({
  buildBookSourceUniverse,
  latestSingleRows,
  rowIsExpired,
  rowToCheck,
  statusLabel,
  reasonLabel,
  safeHost,
  analyzeBookSourceTarget,
  latestMap,
  singleLimitState,
  runLimitState,
  getActiveRunState,
  publicRun,
  BOOK_SOURCE_CHECK_MAX_SOURCES,
  BOOK_SOURCE_CHECK_MAX_REQUESTS,
  getTiming,
});

const {
  getBookSourceCheckDetail,
  listBookSourceCheckRuns,
  previewBookSourceHealthAggregate,
  collectBookSourceUrls,
} = createBookSourceDetailDomain({
  buildBookSourceUniverse,
  rowToCheck,
  rowIsExpired,
  statusLabel,
  singleLimitState,
  publicRun,
  parseJsonArray,
  summarizeBookSourceHealthForUrls,
  itemFromEntry,
});

const { exportBookSourceCheckCsv, exportHost } = createBookSourceExportDomain({
  getBookSourceCheckOverview,
  statusLabel,
  BOOK_SOURCE_CHECK_MAX_SOURCES,
});

const { runBookSourceAutoTickForTest, startBookSourceChecks, stopBookSourceChecks } =
  createBookSourceAutoDomain({
    getActiveRunState,
    startBookSourceCheckRun,
    purgeBookSourceCheckData,
    markInterruptedBookSourceRuns,
    activeRuns,
    LOG_MODULE,
    checkLogger,
    getTiming,
  });

export {
  getBookSourceCheckOverview,
  getBookSourceCheckDetail,
  listBookSourceCheckRuns,
  previewBookSourceHealthAggregate,
  collectBookSourceUrls,
  exportBookSourceCheckCsv,
  purgeBookSourceCheckData,
  markInterruptedBookSourceRuns,
  runBookSourceAutoTickForTest,
  startBookSourceChecks,
  stopBookSourceChecks,
};

export const __test = {
  analyzeL1,
  analyzeL2,
  analyzeBookSourceTarget,
  detectBookSourceChallenge,
  parseBookSourceUserAgent,
  combineBookSourceProbes,
  shouldNotifyBookSourceRun,
  buildBookSourceNotification,
  hashOf,
  runLimitState,
  singleLimitState,
  finalizeSourceTimeout,
  buildBookSourceUniverse,
  insertCheckRow,
  latestRows,
  setBookSourceCheckTimingForTest,
  resetBookSourceCheckTimingForTest,
  notifyCompletedRun,
  exportHost,
};
