/*
 * 产出服务层校验（Phase 3 批次 1，01 §4.3–§4.5 同一套规则，生成时与批准时各做一次）：
 * - 标题：trim 后非空、≤64 字、拒绝 Cc/Cf 不可见字符、全库唯一（生成时友好预检；数据库
 *   UNIQUE 是最终仲裁）；
 * - 类型：widget / report / postmortem，修改不可改（类型变更须删除后新建）；
 * - 三类 definition 封闭形状（00 §4.3 / N2）：键白名单按类型封闭、最多一层子对象、叶子
 *   只能是标量或标量数组；看板组件指标键只能取受控枚举（不开放任意 SQL / 表达式 / 脚本）；
 *   规范化序列化 ≤ 64 KiB（UTF-8 字节）；
 * - 类型专属字段互斥：report 必有 schedule（复用 triggers/cron-schedule.ts 同一解析器），
 *   widget / postmortem 时间表达式必须为空；widget 投递必须为空；
 * - delivery 与触发器同键集同上限（{ channelIds, deepLink }），只存渠道编号；创建 / 修改 / 启用时
 *   经注入依赖校验渠道存在且启用、postmortem.sourceEventId 存在（文案见 validate.ts / gate.ts）；
 * - 任何入参出现 enabled / content / last_generated_at / created_by 等禁键一律拒绝；
 * - 保真：归一化入参经脱敏后必须与原值深度相等，不等即拒绝（固定文案，不掩码不改写）。
 */
import { stableStringify } from '../proposals/audit.js';
import { validateCronSchedule } from '../triggers/cron-schedule.js';
import {
  OUTPUT_DELIVERY_KEYS,
  OUTPUT_DELIVERY_MAX_BYTES,
  OUTPUT_MAX_CHANNELS,
  OUTPUT_NUMERIC_ID_MAX,
  OUTPUT_TITLE_MAX,
  OUTPUT_TYPES,
  type OutputType,
} from './constants.js';
import {
  charLength,
  hasInvisibleChars,
  isPlainRecord,
  pushUnknownKeys,
  validateDefinitionValue,
} from './definition-validate.js';

import { assertSanitizationFidelity, SANITIZATION_FIDELITY_MESSAGE } from '../triggers/validate.js';
import { scanSensitive } from '../tools/projection.js';

export { assertSanitizationFidelity, SANITIZATION_FIDELITY_MESSAGE };

const CREATE_KEYS: ReadonlySet<string> = new Set([
  'title',
  'type',
  'definition',
  'schedule',
  'delivery',
]);
const UPDATE_KEYS: ReadonlySet<string> = new Set(['title', 'definition', 'schedule', 'delivery']);
const FORBIDDEN_KEYS: Readonly<Record<string, string>> = Object.freeze({
  enabled: '字段 enabled 不可由提案指定（启停请使用启停操作）',
  content: '字段 content 不可由提案指定',
  last_generated_at: '字段 last_generated_at 不可由提案指定',
  created_by: '字段 created_by 不可由提案指定',
});

export interface OutputValidationDeps {
  /** 标题唯一性预检（生成时友好错误；数据库 UNIQUE 是最终仲裁）。 */
  titleTaken(title: string, excludeId?: number): boolean;
  /** 投递渠道存在且启用（Phase 3 批次 2：引用存在性；省略时仅形状校验）。 */
  channelEnabled?(id: number): boolean;
  /** 关联状态页事件存在（Phase 3 批次 2；省略时仅形状校验）。 */
  eventExists?(id: number): boolean;
}

export interface OutputValidationOptions {
  mode: 'create' | 'update';
  existingType?: OutputType;
  existingId?: number;
  /** 用户原始入参（update 时传入——对原始键集合做未知键 / 禁键检查）。 */
  rawBody?: Record<string, unknown>;
}

export interface NormalizedOutput {
  title: string;
  type: OutputType;
  definition: Record<string, unknown>;
  schedule: string | null;
  delivery: Record<string, unknown>;
}

export interface OutputValidationResult {
  ok: boolean;
  value?: NormalizedOutput;
  errors?: string[];
  /** 目标名（提案标题固定句式用；`产出「标题」`）。 */
  targetName?: string;
}

/** 地址样式（任意 scheme URL）与形如 JSON 的片段：保真校验一并拒绝（不掩码不改写）。 */
const URL_TOKEN_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/\S+/i;
const JSON_OBJECT_PATTERN = /\{\s*"[^"]*"\s*:/;

function isJsonLikeFragment(text: string): boolean {
  if (JSON_OBJECT_PATTERN.test(text)) return true;
  const trimmed = text.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function containsUrlOrJsonFragment(value: unknown): boolean {
  if (typeof value === 'string') {
    return URL_TOKEN_PATTERN.test(value) || isJsonLikeFragment(value);
  }
  if (Array.isArray(value)) return value.some(containsUrlOrJsonFragment);
  if (typeof value === 'object' && value !== null) {
    return Object.values(value as Record<string, unknown>).some(containsUrlOrJsonFragment);
  }
  return false;
}

function titleValues(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  const out = typeof record.title === 'string' ? [record.title] : [];
  for (const child of Object.values(record)) out.push(...titleValues(child));
  return out;
}

/** 产出域保真断言：共享脱敏保真（凭据 / 地址样式） + 产出域显式禁止任意 URL 与
 * 形如 JSON 的片段（01 §4.3 / AC-06-8；固定文案与触发器同一句，不掩码不改写）；
 * 标题另经 scanSensitive 复扫（D7：防一行含凭据样式的标题使 list_outputs 永久失败关闭）。 */
export function assertOutputFidelity(value: unknown): string[] {
  if (containsUrlOrJsonFragment(value)) return [SANITIZATION_FIDELITY_MESSAGE];
  if (titleValues(value).some((title) => scanSensitive({ title }).length > 0)) {
    return [SANITIZATION_FIDELITY_MESSAGE];
  }
  return assertSanitizationFidelity({ body: value });
}

export function outputDisplayName(title: string): string {
  return `产出「${title}」`;
}

function contextEventMissing(deps: OutputValidationDeps, eventId: number): boolean {
  return deps.eventExists ? !deps.eventExists(eventId) : false;
}

function collectKeyErrors(
  raw: Record<string, unknown>,
  mode: 'create' | 'update',
  errors: string[],
): void {
  const allowed = mode === 'create' ? CREATE_KEYS : UPDATE_KEYS;
  for (const key of Object.keys(raw)) {
    if (Object.hasOwn(FORBIDDEN_KEYS, key)) {
      errors.push(FORBIDDEN_KEYS[key]);
      continue;
    }
    if (key === 'type' && mode === 'update') {
      errors.push('产出类型不可修改，如需变更请删除后重新创建');
      continue;
    }
    if (!allowed.has(key)) errors.push(`字段 ${key} 不可由提案指定`);
  }
}

function validateTitle(
  raw: unknown,
  deps: OutputValidationDeps,
  excludeId: number | undefined,
  errors: string[],
): string {
  if (typeof raw !== 'string') {
    errors.push('标题必须是非空字符串');
    return '';
  }
  const title = raw.trim();
  if (title.length === 0) errors.push('标题不能为空');
  else if (charLength(title) > OUTPUT_TITLE_MAX) errors.push(`标题超过 ${OUTPUT_TITLE_MAX} 字上限`);
  else if (hasInvisibleChars(raw)) errors.push('标题含不可见字符');
  else if (deps.titleTaken(title, excludeId)) errors.push('产出标题重复，请换一个标题');
  return title;
}

function parseType(value: unknown, errors: string[]): OutputType | null {
  if (typeof value === 'string' && (OUTPUT_TYPES as readonly string[]).includes(value)) {
    return value as OutputType;
  }
  errors.push('类型只支持看板组件（widget）、报表订阅（report）与事故复盘（postmortem）');
  return null;
}

function validateSchedule(
  type: OutputType,
  body: Record<string, unknown>,
  errors: string[],
): string | null {
  const raw = body.schedule;
  if (type === 'report') {
    if (typeof raw !== 'string' || raw.trim() === '') {
      errors.push('报表订阅必须提供时间表达式');
      return null;
    }
    const parsed = validateCronSchedule(raw);
    if (!parsed.ok) {
      errors.push(parsed.error ?? '时间表达式有误');
      return null;
    }
    return raw;
  }
  if (raw !== undefined && raw !== null) errors.push('时间表达式只适用于报表订阅（report）');
  return null;
}

function validateDeliveryObject(
  value: Record<string, unknown>,
  deps: OutputValidationDeps,
  errors: string[],
): Record<string, unknown> {
  pushUnknownKeys(value, OUTPUT_DELIVERY_KEYS, '投递配置', errors);
  const normalized: Record<string, unknown> = {};
  if (Object.hasOwn(value, 'channelIds') && value.channelIds !== undefined) {
    if (!Array.isArray(value.channelIds)) {
      errors.push('投递渠道编号必须是正整数数组');
    } else if (value.channelIds.length > OUTPUT_MAX_CHANNELS) {
      errors.push(`投递渠道数量不能超过 ${OUTPUT_MAX_CHANNELS} 个`);
    } else {
      const ids: number[] = [];
      let ok = true;
      for (const id of value.channelIds) {
        if (
          typeof id !== 'number' ||
          !Number.isInteger(id) ||
          id < 1 ||
          id > OUTPUT_NUMERIC_ID_MAX
        ) {
          errors.push('投递渠道编号必须是正整数');
          ok = false;
          continue;
        }
        ids.push(id);
      }
      if (ok) {
        const missing = deps.channelEnabled ? ids.filter((id) => !deps.channelEnabled?.(id)) : [];
        if (missing.length > 0) {
          errors.push(`投递渠道不存在或已停用（编号：${missing.join('、')}）`);
        } else {
          normalized.channelIds = ids;
        }
      }
    }
  }
  if (Object.hasOwn(value, 'deepLink') && value.deepLink !== undefined) {
    if (typeof value.deepLink !== 'boolean') errors.push('投递深链开关必须是布尔');
    else normalized.deepLink = value.deepLink;
  }
  return normalized;
}

function validateDelivery(
  type: OutputType,
  raw: unknown,
  deps: OutputValidationDeps,
  errors: string[],
): Record<string, unknown> {
  if (raw === undefined) return {};
  if (!isPlainRecord(raw)) {
    errors.push('投递配置必须是对象');
    return {};
  }
  const normalized = validateDeliveryObject(raw, deps, errors);
  if (type === 'widget' && Object.keys(raw).length > 0) errors.push('看板组件不支持投递配置');
  if (Buffer.byteLength(stableStringify(normalized), 'utf8') > OUTPUT_DELIVERY_MAX_BYTES) {
    errors.push(`投递配置超过 ${OUTPUT_DELIVERY_MAX_BYTES} 字节上限`);
  }
  return normalized;
}

/**
 * 校验并归一化产出入参（create / update 同一函数，生成时与批准时结论一致）。
 * update 时由调用方先与现值合并为完整 body，并传 rawBody（用户原始入参）做禁键检查。
 */
export function validateOutputBody(
  body: Record<string, unknown>,
  deps: OutputValidationDeps,
  options: OutputValidationOptions,
): OutputValidationResult {
  const errors: string[] = [];
  collectKeyErrors(options.rawBody ?? body, options.mode, errors);
  const typeValue = options.mode === 'create' ? body.type : options.existingType;
  const type = parseType(typeValue, errors);
  const title = validateTitle(
    body.title,
    deps,
    options.mode === 'update' ? options.existingId : undefined,
    errors,
  );
  const definition = type === null ? null : validateDefinitionValue(type, body.definition, errors);
  if (
    type === 'postmortem' &&
    definition !== null &&
    typeof definition.sourceEventId === 'number'
  ) {
    if (contextEventMissing(deps, definition.sourceEventId)) {
      const eventId = definition.sourceEventId;
      if (!errors.includes(`关联事件不存在（编号：${eventId}）`)) {
        errors.push(`关联事件不存在（编号：${eventId}）`);
      }
    }
  }
  const schedule = type === null ? null : validateSchedule(type, body, errors);
  const delivery = type === null ? {} : validateDelivery(type, body.delivery, deps, errors);
  if (errors.length > 0 || type === null || definition === null) {
    return { ok: false, errors: [...new Set(errors)] };
  }
  return {
    ok: true,
    targetName: outputDisplayName(title),
    value: { title, type, definition, schedule, delivery },
  };
}
