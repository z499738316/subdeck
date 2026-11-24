// 设置读取与客户端投影（S6-6b-1 自 src/settings.js 搬入）。
import { getSetting } from '../../../db.js';
import { decryptSecret, maskSecret } from '../../../infra/crypto.js';
import {
  AI_THINKING_MIN_MAX_TOKENS_DEFAULT,
  AI_THINKING_MODES,
  AI_THINKING_OVERRIDES,
  BOOK_SOURCE_CHECK_INTERVAL_DEFAULT,
  BOOK_SOURCE_CHECK_INTERVAL_HOURS,
  CHECK_EXPIRE_DAYS_DEFAULT,
  CHECK_FLOW_THRESHOLD_DEFAULT,
  CHECK_INTERVAL_HOURS,
  DEFAULT_AI_BASE_URL,
  LOG_RETENTION_DAYS_DEFAULT,
  NOTIFY_DEDUPE_MINUTES_DEFAULT,
  VERSION_RETENTION_COUNT_DEFAULT,
  VERSION_RETENTION_COUNT_MAX,
  VERSION_RETENTION_COUNT_MIN,
  VERSION_RETENTION_DAYS_DEFAULT,
  VERSION_RETENTION_DAYS_MAX,
  VERSION_RETENTION_DAYS_MIN,
} from './constants.js';
import {
  normalizeFilingNumber,
  parseBoundedInt,
  parseLogRetentionDays,
  parseRetentionValue,
  parseThinkingThreshold,
  readBooleanSetting,
} from './parse.js';

/** DB 中保留天数的原始值；'' = 未设置（用默认 90），非法值按未设置处理。供设置页回显。 */
export function readStoredLogRetentionDays() {
  const value = String(getSetting('log_retention_days', '') || '').trim();
  return parseLogRetentionDays(value) === null ? '' : value;
}

/** 生效的访问日志保留天数：DB 设置 > 默认 90。 */
export function readLogRetentionDays() {
  const stored = parseLogRetentionDays(getSetting('log_retention_days', ''));
  return stored === null ? LOG_RETENTION_DAYS_DEFAULT : stored;
}

export function readCheckSettings() {
  const rawInterval = parseBoundedInt(getSetting('subscription_check_interval_hours', ''), 1, 168);
  return {
    autoEnabled: readBooleanSetting('subscription_check_auto', true),
    intervalHours: CHECK_INTERVAL_HOURS.includes(rawInterval) ? rawInterval : 6,
    flowThreshold:
      parseBoundedInt(getSetting('subscription_check_flow_threshold', ''), 50, 95) ??
      CHECK_FLOW_THRESHOLD_DEFAULT,
    expireDays:
      parseBoundedInt(getSetting('subscription_check_expire_days', ''), 1, 30) ??
      CHECK_EXPIRE_DAYS_DEFAULT,
  };
}

export function readBookSourceCheckSettings() {
  const rawInterval = parseBoundedInt(getSetting('book_source_check_interval_hours', ''), 1, 168);
  return {
    bookSourceCheckAutoEnabled: readBooleanSetting('book_source_check_auto', false),
    bookSourceCheckIntervalHours: BOOK_SOURCE_CHECK_INTERVAL_HOURS.includes(rawInterval)
      ? rawInterval
      : BOOK_SOURCE_CHECK_INTERVAL_DEFAULT,
  };
}

export function readNotificationDedupeMinutes() {
  return (
    parseBoundedInt(getSetting('notification_dedupe_minutes', ''), 1, 60) ??
    NOTIFY_DEDUPE_MINUTES_DEFAULT
  );
}

/** 生效的版本保留策略；缺失或非法值使用默认 50 / 180。 */
export function readVersionRetention() {
  return {
    count:
      parseBoundedInt(
        getSetting('version_retention_count', ''),
        VERSION_RETENTION_COUNT_MIN,
        VERSION_RETENTION_COUNT_MAX,
      ) ?? VERSION_RETENTION_COUNT_DEFAULT,
    days:
      parseBoundedInt(
        getSetting('version_retention_days', ''),
        VERSION_RETENTION_DAYS_MIN,
        VERSION_RETENTION_DAYS_MAX,
      ) ?? VERSION_RETENTION_DAYS_DEFAULT,
  };
}

/**
 * 校验 PUT /api/settings 的保留策略字段。只校验请求中出现的字段；
 * 返回 { ok, value: { count?, days? } } 或 { ok:false, field, message }。
 */
export function validateVersionRetention(input = {}) {
  const value = {};
  for (const [field, min, max, label] of [
    [
      'versionRetentionCount',
      VERSION_RETENTION_COUNT_MIN,
      VERSION_RETENTION_COUNT_MAX,
      '保留版本数',
    ],
    ['versionRetentionDays', VERSION_RETENTION_DAYS_MIN, VERSION_RETENTION_DAYS_MAX, '保留天数'],
  ]) {
    if (!Object.prototype.hasOwnProperty.call(input, field)) continue;
    const parsed = parseRetentionValue(input[field], min, max);
    if (parsed === null) {
      return {
        ok: false,
        field,
        message: `${label}需为 ${min}–${max} 的整数`,
      };
    }
    value[field] = parsed;
  }
  return { ok: true, value };
}

export function getPublicBaseUrl() {
  return getSetting('public_base_url', '');
}

export function getIcpNumber() {
  return normalizeFilingNumber(getSetting('icp_number', ''));
}

export function getPoliceNumber() {
  return normalizeFilingNumber(getSetting('police_number', ''));
}

/** 读取全局 thinking 紧急覆盖；非法或缺失的值一律回落 none（不覆盖）。 */
export function readAiThinkingOverride() {
  const value = String(getSetting('ai_thinking_override', 'none') || '').trim();
  return AI_THINKING_OVERRIDES.includes(value) ? value : 'none';
}

/** DB 中 thinking 模式的原始值；'' = 未设置（跟随 env），非法值按未设置处理。供设置页回显。 */
export function readStoredAiThinkingMode() {
  const value = String(getSetting('ai_thinking_mode', '') || '').trim();
  return AI_THINKING_MODES.includes(value) ? value : '';
}

/** DB 中 thinking 预算阈值的原始值；'' = 未设置（跟随 env），非法值按未设置处理。供设置页回显。 */
export function readStoredAiThinkingMinMaxTokens() {
  const value = String(getSetting('ai_thinking_min_max_tokens', '') || '').trim();
  return parseThinkingThreshold(value) === null ? '' : value;
}

/** 生效的 thinking 模式：DB 设置 > env AI_THINKING_MODE > 'off'。 */
export function readAiThinkingMode() {
  const stored = readStoredAiThinkingMode();
  if (stored) return stored;
  const mode = String(process.env.AI_THINKING_MODE || '')
    .trim()
    .toLowerCase();
  return mode === 'passthrough' ? 'passthrough' : 'off';
}

/** 生效的预算阈值：DB 设置 > env AI_THINKING_MIN_MAX_TOKENS > 默认 1024；非法值逐级回落。 */
export function readAiThinkingMinMaxTokens() {
  const stored = parseThinkingThreshold(getSetting('ai_thinking_min_max_tokens', ''));
  if (stored !== null) return stored;
  const fromEnv = parseThinkingThreshold(process.env.AI_THINKING_MIN_MAX_TOKENS);
  return fromEnv === null ? AI_THINKING_MIN_MAX_TOKENS_DEFAULT : fromEnv;
}

export function readAiConfig() {
  const encrypted = getSetting('ai_api_key', '');
  return {
    baseUrl: getSetting('ai_base_url', '') || DEFAULT_AI_BASE_URL,
    model: getSetting('ai_model', '') || '',
    apiKey: encrypted ? decryptSecret(encrypted) || '' : '',
  };
}

export function getSettingsForClient() {
  const ai = readAiConfig();
  return {
    aiBaseUrl: ai.baseUrl,
    aiModel: ai.model,
    aiApiKeySet: Boolean(ai.apiKey),
    aiApiKeyMask: maskSecret(ai.apiKey),
    aiThinkingOverride: readAiThinkingOverride(),
    aiThinkingMode: readStoredAiThinkingMode(),
    aiThinkingMinMaxTokens: readStoredAiThinkingMinMaxTokens(),
    // D8：预算执行全局开关，默认开；关闭后不 429、不告警，但计数继续。
    aiBudgetEnforcement: getSetting('ai_budget_enforcement', '1') !== '0',
    logRetentionDays: readStoredLogRetentionDays(),
    publicBaseUrl: getPublicBaseUrl(),
    icpNumber: getIcpNumber(),
    policeNumber: getPoliceNumber(),
    ...readCheckSettings(),
    ...readBookSourceCheckSettings(),
    notificationDedupeMinutes: readNotificationDedupeMinutes(),
    versionRetentionCount: readVersionRetention().count,
    versionRetentionDays: readVersionRetention().days,
  };
}
