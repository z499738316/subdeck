/*
 * 订阅体检域私有入口（S6-6b-2）：公共导出 20 项与 base src/subscription-checks.js
 * 名称/typeof/arity 完全一致；根门面只做本文件 re-export。
 * 常量/标签/阈值/条目组装/域接线在新 core/ 文件，行读写与看板沿用 core/ 既有文件；
 * probe/、run/ 两个既有私有目录 owner 移交 core/shared-deps.js。
 */
export { DEFAULT_SUBSCRIPTION_UA } from './constants.js';
export { errorKindLabel, statusLabel } from './labels.js';
export { evaluateThreshold } from './threshold.js';
export { PROBE_ERROR_CODES, classifyProbeError, parseSubscriptionUserInfo } from './shared-deps.js';
export {
  __test,
  getRun,
  getSubscriptionCheckDetail,
  getSubscriptionCheckOverview,
  probeSubscriptionUrl,
  purgeSubscriptionCheckData,
  renameSubscriptionCheckData,
  runAllLimitState,
  runAutoTickForTest,
  runSubscriptionCheck,
  startRunAll,
  startSubscriptionChecks,
  stopSubscriptionChecks,
} from './domains.js';
