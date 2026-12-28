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
  // 批次 5：模型三键（aiBaseUrl/aiModel/aiApiKey）从通用更新白名单移除——
  // 唯一写入口是工作台配置端点的专用内部方法（T24-03，带旧键 → 「不支持的字段」）。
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
  'speedtestTarget',
  'versionRetentionCount',
  'versionRetentionDays',
  'aiWorkbenchRetentionDays',
  // B-1 终审修复：自动化两键（aiTriggerSchedulerEnabled / aiTriggerDailyRunLimit）不再
  // 进通用更新白名单——无人值守高危控制只走专用 Cookie-only 端点
  // `PUT /api/v1/settings/automation`（唯一写入口 service.updateAutomation）；通用 PUT
  // 提交两键按白名单外字段回 422「不支持的字段」，库值不变。
]);

const RETENTION_FIELDS = new Set(['versionRetentionCount', 'versionRetentionDays']);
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
  if (has('aiWorkbenchRetentionDays')) {
    // 批次 4：AI 工作台保留期。此处只透传原值（白名单防「不支持的字段」误报），
    // 越界/非法由写入层静默忽略不改库（T21-01：读取侧回落默认，绝不解释为 0）。
    mapped.aiWorkbenchRetentionDays = body.aiWorkbenchRetentionDays;
  }
  // B-1 终审修复：自动化两键不再映射（白名单已移除，has() 恒 false）；
  // 专用方法 updateAutomationWithDeps 的入参校验见 validateUpdateAutomation（本文件）。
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

/**
 * 自动运行两键专用校验（B-1 终审修复）：`PUT /api/v1/settings/automation` 专用写入口
 * （service.updateAutomation）的入参校验。口径与通用路径原两键分支等价：
 * - 总开关：布尔（T-S-03(b)）；
 * - 日上限：1–200 整数，越界 422（T-S-03(a)：安全设置不静默忽略）。
 * 未提供的键保持现值；未知键在此层不拒（封闭契约 AUTOMATION_UPDATE
 * additionalProperties:false 已在 schema 层拒绝）。
 */
export function validateUpdateAutomation(input: unknown): {
  ok: boolean;
  fieldErrors: SettingsFieldError[];
  mapped: { aiTriggerSchedulerEnabled?: boolean; aiTriggerDailyRunLimit?: number };
} {
  const body: Record<string, unknown> =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const errors: SettingsFieldError[] = [];
  const mapped: { aiTriggerSchedulerEnabled?: boolean; aiTriggerDailyRunLimit?: number } = {};
  const enabled = body.aiTriggerSchedulerEnabled;
  if (enabled !== undefined) {
    if (typeof enabled !== 'boolean') {
      errors.push(fieldError('aiTriggerSchedulerEnabled', '类型不正确（需要 布尔）'));
    } else mapped.aiTriggerSchedulerEnabled = enabled;
  }
  const limit = body.aiTriggerDailyRunLimit;
  if (limit !== undefined) {
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200) {
      errors.push(fieldError('aiTriggerDailyRunLimit', '必须在 1–200 之间（整数）'));
    } else mapped.aiTriggerDailyRunLimit = limit;
  }
  return { ok: errors.length === 0, fieldErrors: errors, mapped };
}
