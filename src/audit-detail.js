/*
 * 操作日志字段级明细（S6-6b-2 门面化；实现整迁 src/modules/audit-detail/core/）。
 *
 * 所有写操作只通过本域生成 detail：白名单字段、集中脱敏、语义化 8KB 裁剪。
 * 约束（语义零变化，随实现迁移）：
 * - detail 始终是合法 JSON；禁止截断 JSON 字符串；
 * - 密钥/密码/header 值/正文永不落库，只落状态；
 * - URL 只保留 scheme://host[:port]/path，订阅地址只保留 host，通知地址只保留 origin；
 * - 任何返回值都不得包含敏感原文；buildAuditDetail 只序列化白名单结构。
 *
 * S6-6b-2：结构构建/预算压缩/字段推送/工厂装配移入 core/，resources/aggregates/
 * subscriptions/notifications/ai 五个私有目录 owner 移交 core/shared-deps.js；
 * 本文件只做 re-export，公共导出名称/typeof/arity 不变。
 */
export {
  AUDIT_DETAIL_BUDGET,
  AUDIT_DETAIL_MAX,
  AUDIT_DETAIL_VERSION,
  aggregateCreateAudit,
  aggregateDeleteAudit,
  aggregateToggleAudit,
  aggregateUpdateAudit,
  buildAuditDetail,
  credentialsUpdateAudit,
  maskHost,
  maskHostList,
  maskUrl,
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
} from './modules/audit-detail/core/index.js';
