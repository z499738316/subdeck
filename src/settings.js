import { getSetting, setSetting } from './db.js';
import { encryptSecret, decryptSecret, maskSecret } from './infra/crypto.js';
import { HttpError } from './errors.js';
import { normalizePublicBaseUrl } from './public-url.js';

export const DEFAULT_AI_BASE_URL = 'https://api.openai.com/v1';

/*
 * AI 网关 thinking 的全局紧急覆盖，保存在 settings 表（key: ai_thinking_override），
 * 运行时可翻、立即生效，不需要改 docker-compose 或重建容器：
 * - none（默认）：不覆盖，按每个模型资源的 thinkingPolicy / env 阈值决定；
 * - always：所有 Anthropic 上游请求（未显式提供 thinking 时）都注入 {type:"disabled"}；
 * - never：一律不注入。
 * 优先级高于 per-resource 策略与 env，是生产环境的保底开关。
 */
export const AI_THINKING_OVERRIDES = ['none', 'always', 'never'];

/*
 * AI 网关 thinking 的模式与预算阈值同样可以在设置页保存（settings 表
 * ai_thinking_mode / ai_thinking_min_max_tokens），优先级：
 * DB 设置 > 容器 env（AI_THINKING_MODE / AI_THINKING_MIN_MAX_TOKENS）> 代码默认（off / 1024）。
 * 空串表示「未设置，跟随 env」；直读 DB、无缓存，保存后对下一个请求立即生效。
 */
export const AI_THINKING_MODES = ['off', 'passthrough'];
const AI_THINKING_MIN_MAX_TOKENS_DEFAULT = 1024;

/*
 * 访问日志保留天数（settings 表 log_retention_days，1.13.0）。
 * '' / 缺失 / 非法 = 默认 90 天；合法范围 7-365 的整数，越界静默忽略。
 * 只影响访问日志；操作日志固定 365 天（AUDIT_RETENTION_DAYS）。
 */
export const LOG_RETENTION_DAYS_DEFAULT = 90;
const LOG_RETENTION_DAYS_MIN = 7;
const LOG_RETENTION_DAYS_MAX = 365;

/** 解析保留天数：只接受 7-365 的整数字面量（允许首尾空白），其余返回 null。 */
function parseLogRetentionDays(raw) {
  const value = String(raw ?? '').trim();
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed)) return null;
  if (parsed < LOG_RETENTION_DAYS_MIN || parsed > LOG_RETENTION_DAYS_MAX) return null;
  return parsed;
}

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

/** 解析非负整数字面量（允许首尾空白）；空值、小数、负数、超出安全整数范围返回 null。 */
function parseThinkingThreshold(raw) {
  const value = String(raw ?? '').trim();
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/*
 * D2 订阅体检设置（1.22.0）。只增不改：新键缺失时按默认值工作，
 * 旧库无需迁移。范围与产品口径一致：
 * - 自动体检默认开启，间隔 6/12/24 小时（默认 6，最短 6）；
 * - 已用流量 ≥ 50-95%（默认 80）或剩余 ≤ 1-30 天（默认 7）时提醒。
 */
export const CHECK_INTERVAL_HOURS = [6, 12, 24];
export const CHECK_FLOW_THRESHOLD_DEFAULT = 80;
export const CHECK_EXPIRE_DAYS_DEFAULT = 7;
export const NOTIFY_DEDUPE_MINUTES_DEFAULT = 10;

function parseBoundedInt(raw, min, max) {
  const value = String(raw ?? '').trim();
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

function readBooleanSetting(key, fallback) {
  const value = String(getSetting(key, '') || '').trim();
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return fallback;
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

/*
 * D3 书源体检设置（1.24.0）。只增不改：缺省自动体检关闭、间隔 24 小时。
 * 新键 book_source_check_auto / book_source_check_interval_hours。
 */
export const BOOK_SOURCE_CHECK_INTERVAL_HOURS = [24, 72, 168];
const BOOK_SOURCE_CHECK_INTERVAL_DEFAULT = 24;

export function readBookSourceCheckSettings() {
  const rawInterval = parseBoundedInt(
    getSetting('book_source_check_interval_hours', ''),
    1,
    168
  );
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

/*
 * D6 版本保留策略（1.27.0）。默认每资源保留最近 50 个版本或 180 天，
 * 先到者为准；可配置 10-200 个 / 30-365 天。缺失或旧库非法值回落到默认，
 * 不影响旧数据读写。清理由 versions 模块负责，设置只保存数字。
 */
export const VERSION_RETENTION_COUNT_DEFAULT = 50;
export const VERSION_RETENTION_DAYS_DEFAULT = 180;
export const VERSION_RETENTION_COUNT_MIN = 10;
export const VERSION_RETENTION_COUNT_MAX = 200;
export const VERSION_RETENTION_DAYS_MIN = 30;
export const VERSION_RETENTION_DAYS_MAX = 365;

/** 严格解析保留策略：只接受整数（数字或十进制整数字符串），越界/空返回 null。 */
function parseRetentionValue(raw, min, max) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= min && raw <= max ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

/** 生效的版本保留策略；缺失或非法值使用默认 50 / 180。 */
export function readVersionRetention() {
  return {
    count:
      parseBoundedInt(
        getSetting('version_retention_count', ''),
        VERSION_RETENTION_COUNT_MIN,
        VERSION_RETENTION_COUNT_MAX
      ) ?? VERSION_RETENTION_COUNT_DEFAULT,
    days:
      parseBoundedInt(
        getSetting('version_retention_days', ''),
        VERSION_RETENTION_DAYS_MIN,
        VERSION_RETENTION_DAYS_MAX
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
    ['versionRetentionCount', VERSION_RETENTION_COUNT_MIN, VERSION_RETENTION_COUNT_MAX, '保留版本数'],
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

/*
 * 页面底部备案信息（settings 表 icp_number / police_number，1.13.2）。
 * 两个字段都是纯展示文本：去首尾空白、折叠换行，并限制长度避免写入超长内容。
 * 空串 = 不展示；保存后无需重启，下一次页面渲染即生效。
 */
export const FILING_NUMBER_MAX_LENGTH = 64;

function normalizeFilingNumber(raw) {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, FILING_NUMBER_MAX_LENGTH);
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
  const mode = String(process.env.AI_THINKING_MODE || '').trim().toLowerCase();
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

/**
 * 更新设置。aiApiKey：
 * - undefined 或未提供：保持不变
 * - 空字符串：清除
 * - 其他：加密保存
 */
export function updateSettings(input = {}) {
  if (typeof input.aiBaseUrl === 'string') {
    const value = input.aiBaseUrl.trim() || DEFAULT_AI_BASE_URL;
    setSetting('ai_base_url', value.replace(/\/+$/, ''));
  }
  if (typeof input.aiModel === 'string') {
    setSetting('ai_model', input.aiModel.trim());
  }
  if (typeof input.publicBaseUrl === 'string') {
    const raw = input.publicBaseUrl.trim();
    if (!raw) {
      setSetting('public_base_url', '');
    } else {
      const value = normalizePublicBaseUrl(raw);
      if (!value) {
        throw new HttpError(400, '对外地址必须是完整的 http(s) 地址，且不能包含查询参数、锚点或账号密码', {
          code: 'invalid_public_base_url',
          field: 'publicBaseUrl',
        });
      }
      setSetting('public_base_url', value);
    }
  }
  if (typeof input.icpNumber === 'string') {
    setSetting('icp_number', normalizeFilingNumber(input.icpNumber));
  }
  if (typeof input.policeNumber === 'string') {
    setSetting('police_number', normalizeFilingNumber(input.policeNumber));
  }
  if (typeof input.aiThinkingOverride === 'string') {
    const value = input.aiThinkingOverride.trim();
    // 白名单外的值直接忽略，保持现有设置不变（与其他字段的宽松风格一致）。
    if (AI_THINKING_OVERRIDES.includes(value)) {
      setSetting('ai_thinking_override', value);
    }
  }
  if (typeof input.aiThinkingMode === 'string') {
    const value = input.aiThinkingMode.trim();
    // 空串 = 清除 DB 设置（回落 env）；白名单外的值直接忽略。
    if (value === '' || AI_THINKING_MODES.includes(value)) {
      setSetting('ai_thinking_mode', value);
    }
  }
  if (typeof input.aiThinkingMinMaxTokens === 'string') {
    const value = input.aiThinkingMinMaxTokens.trim();
    // 空串 = 清除 DB 设置（回落 env/默认）；只接受非负整数字符串（'0' 合法，
    // 语义 = 从不注入），其余（含超出安全整数范围的数字串）直接忽略。
    if (value === '' || parseThinkingThreshold(value) !== null) {
      setSetting('ai_thinking_min_max_tokens', value);
    }
  }
  if (typeof input.logRetentionDays === 'string') {
    const value = input.logRetentionDays.trim();
    // 空串 = 清除 DB 设置（回落默认 90 天）；只接受 7-365 的整数字符串，
    // 越界或非法值直接忽略，保持现有设置不变（与其他白名单字段风格一致）。
    if (value === '' || parseLogRetentionDays(value) !== null) {
      setSetting('log_retention_days', value);
    }
  }
  if (typeof input.checkAutoEnabled === 'boolean') {
    setSetting('subscription_check_auto', input.checkAutoEnabled ? '1' : '0');
  }
  if (input.checkIntervalHours !== undefined) {
    // 只接受 6/12/24，非法值直接忽略，保持现有设置不变。
    const value = Number(String(input.checkIntervalHours).trim());
    if (CHECK_INTERVAL_HOURS.includes(value)) {
      setSetting('subscription_check_interval_hours', String(value));
    }
  }
  if (input.checkFlowThreshold !== undefined) {
    const value = parseBoundedInt(input.checkFlowThreshold, 50, 95);
    if (value !== null) setSetting('subscription_check_flow_threshold', String(value));
  }
  if (input.checkExpireDays !== undefined) {
    const value = parseBoundedInt(input.checkExpireDays, 1, 30);
    if (value !== null) setSetting('subscription_check_expire_days', String(value));
  }
  if (input.notificationDedupeMinutes !== undefined) {
    const value = parseBoundedInt(input.notificationDedupeMinutes, 1, 60);
    if (value !== null) setSetting('notification_dedupe_minutes', String(value));
  }
  if (typeof input.bookSourceCheckAutoEnabled === 'boolean') {
    setSetting('book_source_check_auto', input.bookSourceCheckAutoEnabled ? '1' : '0');
  }
  if (typeof input.aiBudgetEnforcement === 'boolean') {
    // D8 全局执行开关：只控制 429 与告警，不删除预算配置，计数继续。
    setSetting('ai_budget_enforcement', input.aiBudgetEnforcement ? '1' : '0');
  }
  if (input.bookSourceCheckIntervalHours !== undefined) {
    // 只接受 24/72/168，非法值直接忽略，保持现有设置不变。
    const value = Number(String(input.bookSourceCheckIntervalHours).trim());
    if (BOOK_SOURCE_CHECK_INTERVAL_HOURS.includes(value)) {
      setSetting('book_source_check_interval_hours', String(value));
    }
  }
  if (typeof input.aiApiKey === 'string') {
    const key = input.aiApiKey.trim();
    setSetting('ai_api_key', key ? encryptSecret(key) : '');
  }
  /*
   * 保留策略由接口层先用 validateVersionRetention 校验；这里只写入合法值，
   * 保持 updateSettings 对其他调用方的宽松风格。
   */
  if (input.versionRetentionCount !== undefined) {
    const value = parseRetentionValue(
      input.versionRetentionCount,
      VERSION_RETENTION_COUNT_MIN,
      VERSION_RETENTION_COUNT_MAX
    );
    if (value !== null) setSetting('version_retention_count', String(value));
  }
  if (input.versionRetentionDays !== undefined) {
    const value = parseRetentionValue(
      input.versionRetentionDays,
      VERSION_RETENTION_DAYS_MIN,
      VERSION_RETENTION_DAYS_MAX
    );
    if (value !== null) setSetting('version_retention_days', String(value));
  }
  return getSettingsForClient();
}
