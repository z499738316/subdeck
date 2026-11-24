/*
 * 审计明细域私有入口（S6-6b-2）：公共导出 29 项与 base src/audit-detail.js
 * 名称/typeof/arity 完全一致；根门面只做本文件 re-export。
 * 常量/清洗掩码/结构构建/settings 审计沿用 core/ 既有文件（S6-4），
 * 5 个既有私有目录 owner 移交 core/shared-deps.js。
 */
export { AUDIT_DETAIL_BUDGET, AUDIT_DETAIL_MAX, AUDIT_DETAIL_VERSION } from './constants.js';
export { maskHost, maskHostList, maskUrl } from './sanitize.js';
export { buildAuditDetail } from './detail-builder.js';
export {
  aggregateCreateAudit,
  aggregateDeleteAudit,
  aggregateToggleAudit,
  aggregateUpdateAudit,
  credentialsUpdateAudit,
  notificationCreateAudit,
  notificationDeleteAudit,
  notificationToggleAudit,
  notificationUpdateAudit,
  resourceCreateAudit,
  resourceDeleteAudit,
  resourceDuplicateAudit,
  resourceImportAudit,
  resourceRestoreAudit,
  resourceSyncAudit,
  resourceUpdateAudit,
  settingsUpdateAudit,
  setupAudit,
  subscriptionCreateAudit,
  subscriptionDeleteAudit,
  subscriptionToggleAudit,
  subscriptionUpdateAudit,
} from './audits.js';
