import { buildAuditDetail } from './detail-builder.js';
import {
  listChange,
  memberChange,
  memberIdentityList,
  pushLength,
  pushSecret,
  pushUrlChange,
  pushValue,
  secretStatus,
} from './push.js';
import { maskHost, maskHostList, maskUrl } from './sanitize.js';
import { createSettingsAudit } from './settings.js';
import {
  createAggregateAudit,
  createAiAudit,
  createBookSourceHeaderAudit,
  createNotificationAudit,
  createResourceAudit,
  createSubscriptionAudit,
} from './shared-deps.js';

/*
 * 审计明细域工厂装配（S6-6b-2 自 src/audit-detail.js 移出）。
 * 装配顺序冻结：ai → resource（含书源 header 子审计）→ aggregate → subscription
 * → notification → settings；deps 键/值与 base 一致，脱敏注入不丢。
 */

const { auditPlainObject, pushAiSnapshot, pushAiChanges, aiSceneLabel } = createAiAudit({
  pushSecret,
  pushValue,
  pushUrlChange,
  listChange,
  maskUrl,
});
const resourceAudits = createResourceAudit({
  buildAuditDetail,
  maskUrl,
  maskHost,
  pushValue,
  pushLength,
  pushSecret,
  secretStatus,
  pushUrlChange,
  auditPlainObject,
  pushAiSnapshot,
  pushAiChanges,
  pushBookSourceHeaderChanges: createBookSourceHeaderAudit({ pushSecret })
    .pushBookSourceHeaderChanges,
});
const aggregateAudits = createAggregateAudit({
  buildAuditDetail,
  maskHost,
  pushValue,
  pushSecret,
  secretStatus,
  memberIdentityList,
  memberChange,
  aiSceneLabel,
});
const subscriptionAudits = createSubscriptionAudit({
  buildAuditDetail,
  maskHostList,
  pushValue,
  pushLength,
  pushSecret,
  secretStatus,
  listChange,
});
const notificationAudits = createNotificationAudit({
  buildAuditDetail,
  pushValue,
  pushSecret,
  secretStatus,
  listChange,
});

export const {
  resourceCreateAudit,
  resourceUpdateAudit,
  resourceDeleteAudit,
  resourceDuplicateAudit,
  resourceImportAudit,
  resourceRestoreAudit,
  resourceSyncAudit,
} = resourceAudits;
export const {
  aggregateCreateAudit,
  aggregateUpdateAudit,
  aggregateToggleAudit,
  aggregateDeleteAudit,
} = aggregateAudits;
export const {
  subscriptionCreateAudit,
  subscriptionUpdateAudit,
  subscriptionToggleAudit,
  subscriptionDeleteAudit,
} = subscriptionAudits;
export const {
  notificationCreateAudit,
  notificationUpdateAudit,
  notificationToggleAudit,
  notificationDeleteAudit,
} = notificationAudits;

/* ----------------------------- 系统设置 ----------------------------- */

const settingsAudits = createSettingsAudit(
  Object.freeze({
    buildAuditDetail,
    pushValue,
    pushUrlChange,
    pushSecret,
    secretStatus,
  }),
);

export const { settingsUpdateAudit, credentialsUpdateAudit, setupAudit } = settingsAudits;
