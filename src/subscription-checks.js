/*
 * D2 订阅体检（S6-6b-2 门面化；实现整迁 src/modules/subscription-checks/core/）。
 *
 * - 只探测「代理订阅」首个远程地址，GET 后收到响应头立即取消正文；
 * - 复用 assertSafeUrl 逐跳 SSRF 校验，本批不提供逐订阅内网放行；
 * - 结果只落库 host/状态/TTFB/流量字段/错误类别，不保存完整 URL；
 * - 手动与自动共用同一执行器，进程内保证同一订阅不并发；
 * - 通知派发只入队，不阻塞体检，也不改变体检结果。
 *
 * S6-6b-2：常量/标签/阈值/条目组装/域接线移入 core/，probe/、run/ 两个私有目录
 * owner 移交 core/shared-deps.js；本文件只做 re-export，公共导出名称/typeof/arity
 * 不变，importer 零改动。
 */
export {
  DEFAULT_SUBSCRIPTION_UA,
  PROBE_ERROR_CODES,
  __test,
  classifyProbeError,
  errorKindLabel,
  evaluateThreshold,
  getRun,
  getSubscriptionCheckDetail,
  getSubscriptionCheckOverview,
  parseSubscriptionUserInfo,
  probeSubscriptionUrl,
  purgeSubscriptionCheckData,
  renameSubscriptionCheckData,
  runAllLimitState,
  runAutoTickForTest,
  runSubscriptionCheck,
  startRunAll,
  startSubscriptionChecks,
  statusLabel,
  stopSubscriptionChecks,
} from './modules/subscription-checks/core/index.js';
