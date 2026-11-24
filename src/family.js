/**
 * D11：家庭服务入口与只读状态页门面（S6-6b-3）。
 *
 * 服务 URL 整体加密保存；列表只输出 host（含端口），历史只保存状态、
 * HTTP 状态码与耗时。探测始终是只读 GET，不发送 Cookie / Authorization /
 * 自定义请求头；云元数据地址（尤其 169.254.169.254）即使开启
 * allow_private 也永远阻断。
 *
 * 实现整迁 src/modules/family/core/（常量/URL 安全链/CRUD/探测编排与调度/
 * 状态页/渲染接线）；normalize/probe/render 私有目录经 core/shared-deps.js 桥接。
 * 根文件只做 re-export，45 项导出面与 base 一致。
 */
export { STATUS_PAGE_DEFAULT_SLUG } from './modules/family/family-status-slug.js';
export {
  FAMILY_INTERVAL_MIN,
  FAMILY_INTERVAL_MAX,
  FAMILY_INTERVAL_DEFAULT,
  FAMILY_HISTORY_LIMIT,
  FAMILY_HISTORY_DAYS,
  FAMILY_CHECK_TIMEOUT_MS,
  FAMILY_CHECK_MAX_BYTES,
  FAMILY_CHECK_MAX_REDIRECTS,
  FAMILY_CHECK_CONCURRENCY,
  FAMILY_CHECK_ALL_COOLDOWN_MS,
  FAMILY_NAME_MAX,
  FAMILY_GROUP_MAX,
  FAMILY_URL_MAX,
  FAMILY_STATUSES,
  FAMILY_STATUS_LABELS,
  normalizeFamilyServiceInput,
  serializeFamilyService,
  listFamilyServices,
  getFamilyServiceRow,
  getFamilyService,
  getFamilyServiceWithUrl,
  createFamilyService,
  updateFamilyService,
  deleteFamilyService,
  probeFamilyUrl,
  recordFamilyCheck,
  checkFamilyService,
  isFamilyProbeEnabled,
  setFamilyProbeEnabled,
  checkAllFamilyServices,
  runDueFamilyChecks,
  startFamilyChecks,
  stopFamilyChecks,
  listFamilyChecks,
  getFamilyStatusPageConfig,
  updateFamilyStatusPage,
  clearFamilyStatusPageToken,
  validateFamilyStatusPageToken,
  getFamilyStatusPageLink,
  familyStatusPageData,
  renderFamilyStatusPageHtml,
  getPublicFamilyStatusPage,
  resetFamilyCheckAllLimitForTest,
  familyMetadataHostname,
} from './modules/family/core/index.js';
