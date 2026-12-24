/* SettingsUpdate 严格校验（3.0-B3a 从 settings service 抽出，体积门禁用）。 */
import { normalizePublicBaseUrl } from '../../../infra/public-url.js';
import {
  AI_THINKING_MODES,
  AI_THINKING_OVERRIDES,
  BOOK_SOURCE_CHECK_INTERVAL_HOURS,
  CHECK_INTERVAL_HOURS,
  VERSION_RETENTION_COUNT_MAX,
  VERSION_RETENTION_COUNT_MIN,
  VERSION_RETENTION_DAYS_MAX,
  VERSION_RETENTION_DAYS_MIN,
} from './constants.js';
import {
  parseBoundedInt,
  parseLogRetentionDays,
  parseRetentionValue,
  parseThinkingThreshold,
} from './parse.js';

interface SettingsFieldError {
  path: string;
  message: string;
}

export const WRITABLE_FIELDS = Object.freeze([
  'aiBaseUrl',
  'aiModel',
  'publicBaseUrl',
  'icpNumber',
  'policeNumber',
  'aiThinkingOverride',
  'aiThinkingMode',
  'aiThinkingMinMaxTokens',
  'logRetentionDays',
  'autoEnabled',
  'intervalHours',
  'flowThreshold',
  'expireDays',
  'notificationDedupeMinutes',
  'aggregateExpiryReminderDays',
  'resourceChangeCooldownHours',
  'bookSourceCheckAutoEnabled',
  'aiBudgetEnforcement',
  'bookSourceCheckIntervalHours',
  'aiApiKey',
  'speedtestTarget',
  'versionRetentionCount',
  'versionRetentionDays',
]);

const RETENTION_FIELDS = new Set(['versionRetentionCount', 'versionRetentionDays']);
const AI_BASE_URL_MAX = 500;

/**
 * AI 上游地址：只允许 http(s)、禁止 userinfo/空白/非法端口；空串表示回落默认值。
 * 回环/私网目标按产品设计保留（本机 Ollama 等内网 AI 上游），残余在 03 登记。
 */
function isValidAiBaseUrl(value: string): boolean {
  if (value === '') return true;
  if (value.length > AI_BASE_URL_MAX || /\s/.test(value)) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (!url.hostname) return false;
  if (url.port) {
    const port = Number(url.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

function fieldError(path: string, message: string): SettingsFieldError {
  return { path: `body.${path}`, message };
}

function typeError(field: string, expected: string): SettingsFieldError {
  return fieldError(field, `类型不正确（需要 ${expected}）`);
}

function enumError(field: string, values: (string | number)[]): SettingsFieldError {
  return fieldError(field, `只允许 ${values.join(' / ')}`);
}

function rangeError(field: string, min: number, max: number): SettingsFieldError {
  return fieldError(field, `需要 ${min}–${max} 的整数`);
}

function validateStringFields(
  body: Record<string, unknown>,
  mapped: Record<string, unknown>,
  fail: (error: SettingsFieldError) => void,
  has: (key: string) => boolean,
) {
  if (has('aiBaseUrl')) {
    if (typeof body.aiBaseUrl !== 'string') {
      fail(typeError('aiBaseUrl', '字符串'));
    } else if (!isValidAiBaseUrl(body.aiBaseUrl)) {
      fail(
        fieldError('aiBaseUrl', 'AI 接口地址必须是 http(s) 地址，不能包含账号密码、空白或非法端口'),
      );
    } else {
      mapped.aiBaseUrl = body.aiBaseUrl;
    }
  }
  if (has('aiModel')) {
    if (typeof body.aiModel !== 'string') fail(typeError('aiModel', '字符串'));
    else mapped.aiModel = body.aiModel;
  }
  if (has('speedtestTarget')) {
    const value = String(body.speedtestTarget ?? '').trim();
    if (value && !/^https:\/\//i.test(value)) {
      fail(fieldError('speedtestTarget', '探测目标必须是 https 地址'));
    } else {
      mapped.speedtestTarget = value;
    }
  }
  if (has('publicBaseUrl')) {
    if (typeof body.publicBaseUrl !== 'string') {
      fail(typeError('publicBaseUrl', '字符串'));
      return;
    }
    const raw = body.publicBaseUrl.trim();
    if (raw && !normalizePublicBaseUrl(raw)) {
      fail(
        fieldError(
          'publicBaseUrl',
          '对外地址必须是完整的 http(s) 地址，且不能包含查询参数、锚点或账号密码',
        ),
      );
    } else {
      mapped.publicBaseUrl = body.publicBaseUrl;
    }
  }
  if (has('icpNumber')) {
    if (typeof body.icpNumber !== 'string') fail(typeError('icpNumber', '字符串'));
    else mapped.icpNumber = body.icpNumber;
  }
  if (has('policeNumber')) {
    if (typeof body.policeNumber !== 'string') fail(typeError('policeNumber', '字符串'));
    else mapped.policeNumber = body.policeNumber;
  }
}

function validateThinkingFields(
  body: Record<string, unknown>,
  mapped: Record<string, unknown>,
  fail: (error: SettingsFieldError) => void,
  has: (key: string) => boolean,
) {
  if (has('aiThinkingOverride')) {
    if (!AI_THINKING_OVERRIDES.includes(body.aiThinkingOverride as string)) {
      fail(enumError('aiThinkingOverride', AI_THINKING_OVERRIDES));
    } else mapped.aiThinkingOverride = body.aiThinkingOverride;
  }
  if (has('aiThinkingMode')) {
    if (body.aiThinkingMode !== '' && !AI_THINKING_MODES.includes(body.aiThinkingMode as string)) {
      fail(enumError('aiThinkingMode', ['', ...AI_THINKING_MODES]));
    } else mapped.aiThinkingMode = body.aiThinkingMode;
  }
  if (has('aiThinkingMinMaxTokens')) {
    const value = body.aiThinkingMinMaxTokens;
    if (typeof value !== 'string') fail(typeError('aiThinkingMinMaxTokens', '整数字符串'));
    else if (value !== '' && parseThinkingThreshold(value) === null) {
      fail(fieldError('aiThinkingMinMaxTokens', '需要非负整数字符串'));
    } else mapped.aiThinkingMinMaxTokens = value;
  }
  if (has('logRetentionDays')) {
    const value = body.logRetentionDays;
    if (typeof value !== 'string') fail(typeError('logRetentionDays', '整数字符串'));
    else if (value !== '' && parseLogRetentionDays(value) === null) {
      fail(fieldError('logRetentionDays', '需要 7–365 的整数字符串'));
    } else mapped.logRetentionDays = value;
  }
}

function validateCheckFields(
  body: Record<string, unknown>,
  mapped: Record<string, unknown>,
  fail: (error: SettingsFieldError) => void,
  has: (key: string) => boolean,
) {
  if (has('autoEnabled')) {
    if (typeof body.autoEnabled !== 'boolean') fail(typeError('autoEnabled', '布尔'));
    else mapped.checkAutoEnabled = body.autoEnabled;
  }
  if (has('intervalHours')) {
    if (!CHECK_INTERVAL_HOURS.includes(body.intervalHours as number)) {
      fail(enumError('intervalHours', CHECK_INTERVAL_HOURS));
    } else mapped.checkIntervalHours = body.intervalHours;
  }
  for (const [field, min, max, target] of [
    ['flowThreshold', 50, 95, 'checkFlowThreshold'],
    ['expireDays', 1, 30, 'checkExpireDays'],
    ['notificationDedupeMinutes', 1, 60, 'notificationDedupeMinutes'],
    ['aggregateExpiryReminderDays', 1, 60, 'aggregateExpiryReminderDays'],
    ['resourceChangeCooldownHours', 1, 168, 'resourceChangeCooldownHours'],
  ] as Array<[string, number, number, string]>) {
    if (!has(field)) continue;
    const value = parseBoundedInt(body[field], min, max);
    if (typeof body[field] !== 'number' || value === null) fail(rangeError(field, min, max));
    else mapped[target] = value;
  }
  if (has('bookSourceCheckAutoEnabled')) {
    if (typeof body.bookSourceCheckAutoEnabled !== 'boolean') {
      fail(typeError('bookSourceCheckAutoEnabled', '布尔'));
    } else mapped.bookSourceCheckAutoEnabled = body.bookSourceCheckAutoEnabled;
  }
  if (has('aiBudgetEnforcement')) {
    if (typeof body.aiBudgetEnforcement !== 'boolean')
      fail(typeError('aiBudgetEnforcement', '布尔'));
    else mapped.aiBudgetEnforcement = body.aiBudgetEnforcement;
  }
  if (has('bookSourceCheckIntervalHours')) {
    if (!BOOK_SOURCE_CHECK_INTERVAL_HOURS.includes(body.bookSourceCheckIntervalHours as number)) {
      fail(enumError('bookSourceCheckIntervalHours', BOOK_SOURCE_CHECK_INTERVAL_HOURS));
    } else mapped.bookSourceCheckIntervalHours = body.bookSourceCheckIntervalHours;
  }
}

function validateSecretAndRetention(
  body: Record<string, unknown>,
  mapped: Record<string, unknown>,
  fail: (error: SettingsFieldError) => void,
  has: (key: string) => boolean,
) {
  if (has('aiApiKey')) {
    if (typeof body.aiApiKey !== 'string') fail(typeError('aiApiKey', '字符串'));
    else mapped.aiApiKey = body.aiApiKey;
  }
  if (has('versionRetentionCount')) {
    const value = parseRetentionValue(
      body.versionRetentionCount,
      VERSION_RETENTION_COUNT_MIN,
      VERSION_RETENTION_COUNT_MAX,
    );
    if (typeof body.versionRetentionCount !== 'number' || value === null) {
      fail(
        rangeError(
          'versionRetentionCount',
          VERSION_RETENTION_COUNT_MIN,
          VERSION_RETENTION_COUNT_MAX,
        ),
      );
    } else mapped.versionRetentionCount = value;
  }
  if (has('versionRetentionDays')) {
    const value = parseRetentionValue(
      body.versionRetentionDays,
      VERSION_RETENTION_DAYS_MIN,
      VERSION_RETENTION_DAYS_MAX,
    );
    if (typeof body.versionRetentionDays !== 'number' || value === null) {
      fail(
        rangeError('versionRetentionDays', VERSION_RETENTION_DAYS_MIN, VERSION_RETENTION_DAYS_MAX),
      );
    } else mapped.versionRetentionDays = value;
  }
}

/** 严格校验 SettingsUpdate；返回 { ok:true, mapped, retentionChanged } 或 fieldErrors。 */
export type UpdateValidation =
  | { ok: true; mapped: Record<string, unknown>; retentionChanged: boolean }
  | { ok: false; fieldErrors: SettingsFieldError[] };

export function validateUpdate(input: unknown): UpdateValidation {
  const body: Record<string, unknown> =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const errors: SettingsFieldError[] = [];
  const mapped: Record<string, unknown> = {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);
  const fail = (error: SettingsFieldError) => errors.push(error);

  for (const key of Object.keys(body)) {
    if (!WRITABLE_FIELDS.includes(key)) fail(fieldError(key, '不支持的字段'));
  }
  validateStringFields(body, mapped, fail, has);
  validateThinkingFields(body, mapped, fail, has);
  validateCheckFields(body, mapped, fail, has);
  validateSecretAndRetention(body, mapped, fail, has);

  if (errors.length) return { ok: false, fieldErrors: errors.slice(0, 20) };
  return {
    ok: true,
    mapped,
    retentionChanged: Object.keys(body).some((key) => RETENTION_FIELDS.has(key)),
  };
}
