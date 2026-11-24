/*
 * TVBox 体检域私有入口（S6-6b-2）：公共导出 36 项与 base src/tvbox-checks.js
 * 名称/typeof/arity 完全一致；根门面只做本文件 re-export。
 * 常量/标签/timing 单例/行映射/频道查询/看板/详情/域接线在新 core/ 文件；
 * fetch/、run/ 两个既有私有目录 owner 移交 core/shared-deps.js。
 */
export {
  DEFAULT_TVBOX_UA,
  TVBOX_CHECK_HISTORY_LIMIT,
  TVBOX_CHECK_MAX_REQUESTS,
  TVBOX_CHECK_MAX_RESOURCES,
  TVBOX_CHECK_MAX_TARGETS,
  TVBOX_CHECK_RETENTION_DAYS,
  TVBOX_CHECK_STATUSES,
  TVBOX_CHANNEL_STORE_LIMIT,
  TVBOX_LIVE_CACHE_TTL_MS,
  TVBOX_REASON_META,
  TVBOX_SAMPLE_MAX,
  TVBOX_SAMPLE_PER_LIST,
} from './constants.js';
export { resetTvboxCheckTimingForTest, setTvboxCheckTimingForTest } from './timing.js';
export { tvboxReasonLabel, tvboxStatusLabel, tvboxTargetTypeLabel } from './labels.js';
export { invalidateTvboxLiveChannels } from './queries.js';
export { getTvboxCheckSummary } from './summary.js';
export { getTvboxCheckDetail } from './detail.js';
export {
  __test,
  analyzeTvboxTargetUrl,
  buildTvboxNotification,
  buildTvboxUniverse,
  cancelTvboxCheckRun,
  extractTvboxTargets,
  getTvboxCheckRun,
  listTvboxCheckRuns,
  markInterruptedTvboxRuns,
  parseTvboxLiveList,
  previewTvboxTemplates,
  probeTvboxTarget,
  purgeTvboxCheckData,
  startTvboxCheckRun,
  startTvboxChecks,
  stopTvboxChecks,
} from './domains.js';
