/*
 * 设置读取服务（3.0-B3a）：默认值、白名单与投影规则只有这一份实现。
 * 具体字段 helper 在 read-helpers.js；本文件只做 deps 绑定与导出。
 */
import {
  getSettingsForClient,
  readAggregateExpiryReminderDays,
  readAiConfig,
  readAiThinkingMinMaxTokens,
  readAiThinkingMode,
  readAiThinkingOverride,
  readBookSourceCheckSettings,
  readCheckSettings,
  readLogRetentionDays,
  readNotificationDedupeMinutes,
  readStoredAiThinkingMinMaxTokens,
  readStoredAiThinkingMode,
  readStoredLogRetentionDays,
  readVersionRetention,
  validateVersionRetention,
} from './read-helpers.js';
import { normalizeFilingNumber } from './parse.js';

type GetSetting = (key: string, fallback?: string) => string;

interface SettingsReadServiceDeps {
  getSetting: GetSetting;
  decryptSecret: (payload: string) => string | null;
  maskSecret?: (secret: string) => string;
  env?: NodeJS.ProcessEnv;
}

export function createSettingsReadService(deps: SettingsReadServiceDeps) {
  const { getSetting, decryptSecret, maskSecret, env = process.env } = deps;
  if (typeof getSetting !== 'function' || typeof decryptSecret !== 'function') {
    throw new Error('createSettingsReadService 需要 getSetting/decryptSecret');
  }
  const mask: (secret: string) => string = typeof maskSecret === 'function' ? maskSecret : () => '';
  const ctx = { getSetting, decryptSecret, maskSecret: mask };
  return {
    validateVersionRetention,
    getPublicBaseUrl: () => getSetting('public_base_url', ''),
    getIcpNumber: () => normalizeFilingNumber(getSetting('icp_number', '')),
    getPoliceNumber: () => normalizeFilingNumber(getSetting('police_number', '')),
    readStoredLogRetentionDays: () => readStoredLogRetentionDays(getSetting),
    readLogRetentionDays: () => readLogRetentionDays(getSetting),
    readCheckSettings: () => readCheckSettings(getSetting),
    readBookSourceCheckSettings: () => readBookSourceCheckSettings(getSetting),
    readNotificationDedupeMinutes: () => readNotificationDedupeMinutes(getSetting),
    readAggregateExpiryReminderDays: () => readAggregateExpiryReminderDays(getSetting),
    readVersionRetention: () => readVersionRetention(getSetting),
    readAiThinkingOverride: () => readAiThinkingOverride(getSetting),
    readStoredAiThinkingMode: () => readStoredAiThinkingMode(getSetting),
    readStoredAiThinkingMinMaxTokens: () => readStoredAiThinkingMinMaxTokens(getSetting),
    readAiThinkingMode: () => readAiThinkingMode(getSetting, env),
    readAiThinkingMinMaxTokens: () => readAiThinkingMinMaxTokens(getSetting, env),
    readAiConfig: () => readAiConfig(ctx),
    getSettingsForClient: () => getSettingsForClient(ctx),
  };
}
