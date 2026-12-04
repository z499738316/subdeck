// 设置读取旧门面绑定（3.0-B3a：规则实现抽到 read-service.js）。
// 旧 HTTP 继续用旧 db 与 infra/crypto 的默认实例，导出名与返回形状保持不变。
import { getSetting } from '../../../db.js';
import { decryptSecret, maskSecret } from '../../../infra/crypto.js';
import { createSettingsReadService } from './read-service.js';

const reader = createSettingsReadService({ getSetting, decryptSecret, maskSecret });

export const readStoredLogRetentionDays = reader.readStoredLogRetentionDays;
export const readLogRetentionDays = reader.readLogRetentionDays;
export const readCheckSettings = reader.readCheckSettings;
export const readBookSourceCheckSettings = reader.readBookSourceCheckSettings;
export const readNotificationDedupeMinutes = reader.readNotificationDedupeMinutes;
export const readVersionRetention = reader.readVersionRetention;
export const validateVersionRetention = reader.validateVersionRetention;
export const getPublicBaseUrl = reader.getPublicBaseUrl;
export const getIcpNumber = reader.getIcpNumber;
export const getPoliceNumber = reader.getPoliceNumber;
export const readAiThinkingOverride = reader.readAiThinkingOverride;
export const readStoredAiThinkingMode = reader.readStoredAiThinkingMode;
export const readStoredAiThinkingMinMaxTokens = reader.readStoredAiThinkingMinMaxTokens;
export const readAiThinkingMode = reader.readAiThinkingMode;
export const readAiThinkingMinMaxTokens = reader.readAiThinkingMinMaxTokens;
export const readAiConfig = reader.readAiConfig;
export const getSettingsForClient = reader.getSettingsForClient;
