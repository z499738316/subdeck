/*
 * 书源可达性体检（S6-6b-2 门面化；实现整迁 src/modules/book-source-checks/core/）。
 *
 * D3 只做网络层探测：不执行书源 JS、不解析搜索/目录/正文规则，不修改书源。
 * 结果分三态：pass / suspect / unknown；拿不准一律 unknown，宁可漏报不误报。
 *
 * 安全约束（语义零变化，随实现迁移）：只允许 http/https 并逐跳复用 assertSafeUrl、
 * 默认阻止内网/本机；只发送 User-Agent；DB 只存 hash/host/名称/状态与指标；
 * 响应正文最多读取 2 MB 并随后丢弃。
 *
 * S6-6b-2：常量/标签/timing 单例/探测构造/全集/健康查询/域接线移入 core/，
 * 既有 7 个私有目录 owner 移交 core/shared-deps.js。本文件只做 re-export，
 * 公共导出名称/typeof/arity 不变，importer 零改动。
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
  __test,
  analyzeBookSourceTarget,
  buildBookSourceNotification,
  buildBookSourceUniverse,
  cancelBookSourceCheckRun,
  collectBookSourceUrls,
  combineBookSourceProbes,
  detectBookSourceChallenge,
  estimateBookSourceCheckScope,
  exportBookSourceCheckCsv,
  getActiveSuspectHashes,
  getBookSourceCheckDetail,
  getBookSourceCheckOverview,
  getBookSourceCheckRun,
  getBookSourceHealthMap,
  listBookSourceCheckRuns,
  markInterruptedBookSourceRuns,
  parseBookSourceUserAgent,
  previewBookSourceHealthAggregate,
  probeBookSourceEntry,
  probeBookSourceUrl,
  purgeBookSourceCheckData,
  reasonLabel,
  resetBookSourceCheckTimingForTest,
  runBookSourceAutoTickForTest,
  runSingleBookSourceCheck,
  setBookSourceCheckTimingForTest,
  startBookSourceCheckRun,
  startBookSourceChecks,
  statusLabel,
  stopBookSourceChecks,
  summarizeBookSourceHealthForUrls,
} from './modules/book-source-checks/core/index.js';
