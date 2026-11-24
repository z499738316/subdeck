/*
 * W2-D4 · TVBox / 直播源体检（S6-6b-2 门面化；实现整迁 src/modules/tvbox-checks/core/）。
 *
 * 只做 HTTP 层探测：不执行 TVBox 内容中的脚本、不读取 jar 字段、不代理视频流、
 * 不自动删除/停用源。结果只保存 host、状态、原因码、耗时、字节数、频道名/分组/
 * tvg-id 与目标 host，不保存完整 URL、查询串或响应正文（安全语义随实现迁移）。
 *
 * S6-6b-2：常量/标签/timing 单例/行映射/频道缓存查询/看板/详情/域接线移入 core/，
 * fetch/、run/ 两个私有目录 owner 移交 core/shared-deps.js；本文件只做 re-export，
 * 公共导出名称/typeof/arity 不变，importer 零改动。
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
  __test,
  analyzeTvboxTargetUrl,
  buildTvboxNotification,
  buildTvboxUniverse,
  cancelTvboxCheckRun,
  extractTvboxTargets,
  getTvboxCheckDetail,
  getTvboxCheckRun,
  getTvboxCheckSummary,
  invalidateTvboxLiveChannels,
  listTvboxCheckRuns,
  markInterruptedTvboxRuns,
  parseTvboxLiveList,
  previewTvboxTemplates,
  probeTvboxTarget,
  purgeTvboxCheckData,
  resetTvboxCheckTimingForTest,
  setTvboxCheckTimingForTest,
  startTvboxCheckRun,
  startTvboxChecks,
  stopTvboxChecks,
  tvboxReasonLabel,
  tvboxStatusLabel,
  tvboxTargetTypeLabel,
} from './modules/tvbox-checks/core/index.js';
