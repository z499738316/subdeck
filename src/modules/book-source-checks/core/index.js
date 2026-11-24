/*
 * 书源体检域私有入口（S6-6b-2）：公共导出 40 项与 base src/book-source-checks.js
 * 名称/typeof/arity 完全一致；根门面只做本文件 re-export。
 * 常量/标签/timing 单例/探测构造/全集/DB 行与健康查询/域接线分别位于同目录各文件。
 */
export {
  BOOK_SOURCE_CHECK_HISTORY_LIMIT,
  BOOK_SOURCE_CHECK_MAX_REQUESTS,
  BOOK_SOURCE_CHECK_MAX_SOURCES,
  BOOK_SOURCE_CHECK_STATUSES,
  BOOK_SOURCE_EXPIRE_DAYS,
  BOOK_SOURCE_KEY_PLACEHOLDER,
  DEFAULT_BOOK_SOURCE_UA,
  REASON_META,
} from './constants.js';
export { reasonLabel, statusLabel } from './labels.js';
export { resetBookSourceCheckTimingForTest, setBookSourceCheckTimingForTest } from './timing.js';
export {
  analyzeBookSourceTarget,
  detectBookSourceChallenge,
  parseBookSourceUserAgent,
} from './analyze.js';
export { buildBookSourceUniverse } from './universe.js';
export {
  getActiveSuspectHashes,
  getBookSourceHealthMap,
  summarizeBookSourceHealthForUrls,
} from './health.js';
export {
  __test,
  buildBookSourceNotification,
  cancelBookSourceCheckRun,
  collectBookSourceUrls,
  combineBookSourceProbes,
  estimateBookSourceCheckScope,
  exportBookSourceCheckCsv,
  getBookSourceCheckDetail,
  getBookSourceCheckOverview,
  getBookSourceCheckRun,
  listBookSourceCheckRuns,
  markInterruptedBookSourceRuns,
  previewBookSourceHealthAggregate,
  probeBookSourceEntry,
  probeBookSourceUrl,
  purgeBookSourceCheckData,
  runBookSourceAutoTickForTest,
  runSingleBookSourceCheck,
  startBookSourceCheckRun,
  startBookSourceChecks,
  stopBookSourceChecks,
} from './domains.js';
