/* 设置读取 helper（3.0-B3a 从 read-service.js 抽出，体积门禁用）。 */
import { parseTriggerDailyRunLimit } from '../../../shared/number.js';
import {
  AGGREGATE_EXPIRY_REMINDER_DAYS_DEFAULT,
  AGGREGATE_EXPIRY_REMINDER_DAYS_MAX,
  AGGREGATE_EXPIRY_REMINDER_DAYS_MIN,
  AI_THINKING_MIN_MAX_TOKENS_DEFAULT,
  AI_THINKING_MODES,
  AI_THINKING_OVERRIDES,
  AI_WORKBENCH_RETENTION_DAYS_DEFAULT,
  AI_WORKBENCH_RETENTION_DAYS_MAX,
  AI_WORKBENCH_RETENTION_DAYS_MIN,
  BOOK_SOURCE_CHECK_INTERVAL_DEFAULT,
  BOOK_SOURCE_CHECK_INTERVAL_HOURS,
  CHECK_EXPIRE_DAYS_DEFAULT,
  CHECK_FLOW_THRESHOLD_DEFAULT,
  CHECK_INTERVAL_HOURS,
  DEFAULT_AI_BASE_URL,
  LOG_RETENTION_DAYS_DEFAULT,
  NOTIFY_DEDUPE_MINUTES_DEFAULT,
  RESOURCE_CHANGE_COOLDOWN_HOURS_DEFAULT,
  RESOURCE_CHANGE_COOLDOWN_HOURS_MAX,
  RESOURCE_CHANGE_COOLDOWN_HOURS_MIN,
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

type GetSetting = (key: string, fallback?: string) => string;

interface SettingsClientContext {
  getSetting: GetSetting;
  decryptSecret: (payload: string) => string | null;
  maskSecret: (secret: string) => string;
}

export function readStoredLogRetentionDays(getSetting: GetSetting) {
  const value = String(getSetting('log_retention_days', '') || '').trim();
  return parseLogRetentionDays(value) === null ? '' : value;
}

export function readLogRetentionDays(getSetting: GetSetting) {
  const stored = parseLogRetentionDays(getSetting('log_retention_days', ''));
  return stored === null ? LOG_RETENTION_DAYS_DEFAULT : stored;
}

/**
 * AI 工作台对话保留天数（批次 4）：settings 键 ai_workbench_retention_days。
 * 读取侧越界 / 非法 / 缺失回落默认 90（与日志保留期同口径），绝不解释为 0。
 * 视图投影（getSettingsForClient）由设置读写契约扩展方接线；清理调度经服务方法读取。
 */
export function readAiWorkbenchRetentionDays(getSetting: GetSetting): number {
  const stored = parseBoundedInt(
    getSetting('ai_workbench_retention_days', ''),
    AI_WORKBENCH_RETENTION_DAYS_MIN,
    AI_WORKBENCH_RETENTION_DAYS_MAX,
  );
  return stored === null ? AI_WORKBENCH_RETENTION_DAYS_DEFAULT : stored;
}

export function readCheckSettings(getSetting: GetSetting) {
  const rawInterval = parseBoundedInt(getSetting('subscription_check_interval_hours', ''), 1, 168);
  return {
    autoEnabled: readBooleanSetting(getSetting('subscription_check_auto', ''), true),
    intervalHours:
      rawInterval !== null && CHECK_INTERVAL_HOURS.includes(rawInterval) ? rawInterval : 6,
    flowThreshold:
      parseBoundedInt(getSetting('subscription_check_flow_threshold', ''), 50, 95) ??
      CHECK_FLOW_THRESHOLD_DEFAULT,
    expireDays:
      parseBoundedInt(getSetting('subscription_check_expire_days', ''), 1, 30) ??
      CHECK_EXPIRE_DAYS_DEFAULT,
  };
}

export function readBookSourceCheckSettings(getSetting: GetSetting) {
  const rawInterval = parseBoundedInt(getSetting('book_source_check_interval_hours', ''), 1, 168);
  return {
    bookSourceCheckAutoEnabled: readBooleanSetting(getSetting('book_source_check_auto', ''), false),
    bookSourceCheckIntervalHours:
      rawInterval !== null && BOOK_SOURCE_CHECK_INTERVAL_HOURS.includes(rawInterval)
        ? rawInterval
        : BOOK_SOURCE_CHECK_INTERVAL_DEFAULT,
  };
}

export function readNotificationDedupeMinutes(getSetting: GetSetting) {
  return (
    parseBoundedInt(getSetting('notification_dedupe_minutes', ''), 1, 60) ??
    NOTIFY_DEDUPE_MINUTES_DEFAULT
  );
}

export function readResourceChangeCooldownHours(getSetting: GetSetting) {
  return (
    parseBoundedInt(
      getSetting('resource_change_cooldown_hours', ''),
      RESOURCE_CHANGE_COOLDOWN_HOURS_MIN,
      RESOURCE_CHANGE_COOLDOWN_HOURS_MAX,
    ) ?? RESOURCE_CHANGE_COOLDOWN_HOURS_DEFAULT
  );
}

export function readAggregateExpiryReminderDays(getSetting: GetSetting) {
  return (
    parseBoundedInt(
      getSetting('aggregate_expiry_reminder_days', ''),
      AGGREGATE_EXPIRY_REMINDER_DAYS_MIN,
      AGGREGATE_EXPIRY_REMINDER_DAYS_MAX,
    ) ?? AGGREGATE_EXPIRY_REMINDER_DAYS_DEFAULT
  );
}

export function readVersionRetention(getSetting: GetSetting) {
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

export function validateVersionRetention(input: Record<string, unknown> = {}) {
  const value: Record<string, number> = {};
  for (const [field, min, max, label] of [
    [
      'versionRetentionCount',
      VERSION_RETENTION_COUNT_MIN,
      VERSION_RETENTION_COUNT_MAX,
      '保留版本数',
    ],
    ['versionRetentionDays', VERSION_RETENTION_DAYS_MIN, VERSION_RETENTION_DAYS_MAX, '保留天数'],
  ] as Array<[string, number, number, string]>) {
    if (!Object.prototype.hasOwnProperty.call(input, field)) continue;
    const parsed = parseRetentionValue(input[field], min, max);
    if (parsed === null) {
      return { ok: false, field, message: `${label}需为 ${min}–${max} 的整数` };
    }
    value[field] = parsed;
  }
  return { ok: true, value };
}

export function readAiThinkingOverride(getSetting: GetSetting) {
  const value = String(getSetting('ai_thinking_override', 'none') || '').trim();
  return AI_THINKING_OVERRIDES.includes(value) ? value : 'none';
}

export function readStoredAiThinkingMode(getSetting: GetSetting) {
  const value = String(getSetting('ai_thinking_mode', '') || '').trim();
  return AI_THINKING_MODES.includes(value) ? value : '';
}

export function readStoredAiThinkingMinMaxTokens(getSetting: GetSetting) {
  const value = String(getSetting('ai_thinking_min_max_tokens', '') || '').trim();
  return parseThinkingThreshold(value) === null ? '' : value;
}

export function readAiThinkingMode(getSetting: GetSetting, env: NodeJS.ProcessEnv) {
  const stored = readStoredAiThinkingMode(getSetting);
  if (stored) return stored;
  const mode = String(env.AI_THINKING_MODE || '')
    .trim()
    .toLowerCase();
  return mode === 'passthrough' ? 'passthrough' : 'off';
}

export function readAiThinkingMinMaxTokens(getSetting: GetSetting, env: NodeJS.ProcessEnv) {
  const stored = parseThinkingThreshold(getSetting('ai_thinking_min_max_tokens', ''));
  if (stored !== null) return stored;
  const fromEnv = parseThinkingThreshold(env.AI_THINKING_MIN_MAX_TOKENS);
  return fromEnv === null ? AI_THINKING_MIN_MAX_TOKENS_DEFAULT : fromEnv;
}

/** 解密后的 AI 配置；只允许 reveal/连接测试使用，不得整体写入响应/审计。 */
export function readAiConfig({ getSetting, decryptSecret }: SettingsClientContext): {
  baseUrl: string;
  model: string;
  apiKey: string;
} {
  const encrypted = getSetting('ai_api_key', '');
  return {
    baseUrl: getSetting('ai_base_url', '') || DEFAULT_AI_BASE_URL,
    model: getSetting('ai_model', '') || '',
    apiKey: encrypted ? decryptSecret(encrypted) || '' : '',
  };
}

/** 工作台模型配置专用投影（批次 5，T25-05）：四字段，解密只发生在此处。 */
export function readAiWorkbenchConfigView(ctx: SettingsClientContext) {
  const ai = readAiConfig(ctx);
  return {
    aiBaseUrl: ai.baseUrl,
    aiModel: ai.model,
    aiApiKeySet: Boolean(ai.apiKey),
    aiApiKeyMask: ctx.maskSecret(ai.apiKey),
  };
}

export function getSettingsForClient(ctx: SettingsClientContext) {
  const { getSetting } = ctx;
  // 批次 5（T25-05）：通用设置视图不再含模型三键四字段，也不再为掩码解密上游密钥；
  // 专用 AI 配置投影见 readAiWorkbenchConfigView（工作台配置端点唯一消费方）。
  return {
    aiThinkingOverride: readAiThinkingOverride(getSetting),
    aiThinkingMode: readStoredAiThinkingMode(getSetting),
    aiThinkingMinMaxTokens: readStoredAiThinkingMinMaxTokens(getSetting),
    aiBudgetEnforcement: getSetting('ai_budget_enforcement', '1') !== '0',
    logRetentionDays: readStoredLogRetentionDays(getSetting),
    aiWorkbenchRetentionDays: readAiWorkbenchRetentionDays(getSetting),
    publicBaseUrl: getSetting('public_base_url', ''),
    icpNumber: normalizeFilingNumber(getSetting('icp_number', '')),
    policeNumber: normalizeFilingNumber(getSetting('police_number', '')),
    ...readCheckSettings(getSetting),
    ...readBookSourceCheckSettings(getSetting),
    notificationDedupeMinutes: readNotificationDedupeMinutes(getSetting),
    resourceChangeCooldownHours: readResourceChangeCooldownHours(getSetting),
    aggregateExpiryReminderDays: readAggregateExpiryReminderDays(getSetting),
    versionRetentionCount: readVersionRetention(getSetting).count,
    versionRetentionDays: readVersionRetention(getSetting).days,
    speedtestTarget: getSetting('speedtest_target', ''),
    // 自动运行（批次 3，N1）：总开关缺省关（只认 '1'/'true'）；日上限缺省 10、
    // 非法值回落 10（读取端唯一解析在触发器 limits.triggerDailyRunLimitOf——
    // 设置视图独立解析口径一致：clamp 1..200、绝不解释为无上限）。
    aiTriggerSchedulerEnabled: readTriggerSchedulerEnabled(getSetting),
    aiTriggerDailyRunLimit: readTriggerDailyRunLimit(getSetting),
  };
}

/** 总开关读取（与 isSchedulerEnabled 同一口径：'1'/'true' 视为开，其余关）。 */
function readTriggerSchedulerEnabled(
  getSetting: (key: string, fallback?: string) => string,
): boolean {
  const raw = getSetting('ai_trigger_scheduler_enabled', '0');
  return raw === '1' || raw === 'true';
}

/** 日上限读取（1–200；非法回落 10；m4：与调度消费点同一严格解析 shared/number.ts）。 */
function readTriggerDailyRunLimit(getSetting: (key: string, fallback?: string) => string): number {
  return parseTriggerDailyRunLimit(getSetting('ai_trigger_daily_run_limit', ''), 10, 200);
}
