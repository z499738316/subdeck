/*
 * 设置/账号审计明细叶子出口（B3a）：只装配 settings.js 需要的 deps，
 * 避免 3.0 路由 import 根 audit-detail 门面时把 resources/aggregates 等
 * 旧工厂（连带旧 db）拉进进程。
 */
import { buildAuditDetail } from './detail-builder.js';
import { createSettingsAudit } from './settings.js';
import { pushSecret, pushUrlChange, pushValue, secretStatus } from './push.js';

const settingsAudits = createSettingsAudit({
  buildAuditDetail,
  pushValue,
  pushUrlChange,
  pushSecret,
  secretStatus,
});

export const { settingsUpdateAudit, credentialsUpdateAudit, setupAudit } = settingsAudits;
