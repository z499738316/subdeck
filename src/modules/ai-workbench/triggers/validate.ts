/*
 * 触发器服务层校验（Phase 2 批次 1，01 §4.2 同一套规则，生成时与批准时各做一次——
 * dryRun 与批准复核调用同一函数，AC-06-9）：
 * - 类型枚举只开放 cron / event；webhook 给出「暂未开放」固定文案（T3-05 双层校验的服务层）；
 * - 类型专属字段互斥：cron 必有 schedule 且无 event_key；event 反之；
 * - 类型不可修改（update 携带 type 拒绝）、enabled 不在 create/update 入参、
 *   webhook_token 任何入参都不接受（schema 封闭 + 本文件对直接构造 payload 兜底）；
 * - 三个 JSON 字段（filter / delivery / dedupe）：可省略（存默认空对象）、必须是纯对象、
 *   值只能是标量或标量数组（深度不超过契约可表达层）、规范化序列化 ≤ 4096 字节；
 *   不校验引用有效性（N3：事件目录 / 渠道存在性随批 2 消费方定义）；
 * - 名称：trim 后非空、≤64 字、拒绝 Unicode Cc/Cf 不可见字符（防同形重名），
 *   唯一性以数据库 UNIQUE 为准，此处只做生成时的友好预检（T3-01）；
 * - 提示词模板：非纯空白、≤8000 字、拒绝 Cc/Cf；
 * - 指定角色：用角色名，须存在（查 ai_workbench_agents；省略 = 自动）；
 * - 保真（T3-03）：归一化后做脱敏一致性断言——sanitizeValue(归一化入参) 与原值
 *   深度相等，不等即拒绝（固定文案），不静默改写存储内容。
 */
import { isInvisibleCodePoint, sanitizeValue } from '../../../shared/version-redaction.js';
import { validateTemplatePlaceholders } from './render.js';
import { stableStringify } from '../proposals/audit.js';
import { isKnownEventKey, filterableFieldNames } from './events.js';

/** 本批开放创建的触发器类型（Webhook 随入口批次开放；数据库 CHECK 同集合）。 */
export const TRIGGER_TYPES = ['cron', 'event'] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

/** 触发器类型在数据库与运行表 trigger_type 的全集（webhook 本批不开放创建）。 */
export const TRIGGER_TYPE_STORAGE_VALUES = ['cron', 'event', 'webhook'] as const;

export const TRIGGER_NAME_MAX = 64;
export const TRIGGER_SCHEDULE_MAX = 512;
export const TRIGGER_EVENT_KEY_MAX = 64;
export const TRIGGER_PROMPT_MAX = 8000;
/** JSON 字段单个体积上限（规范化序列化后 UTF-8 字节）。 */
export const TRIGGER_JSON_FIELD_MAX_BYTES = 4096;
/** 事件键格式（线性锚定，无回溯）：小写字母 / 数字 / 下划线 / 点号。 */
const EVENT_KEY_PATTERN = /^[a-z0-9_.]{1,64}$/;

const WEBHOOK_TYPE_MESSAGE = '该类型暂未开放，当前可用类型：定时（cron）、事件（event）';

/**
 * 入参键白名单（MIN-3 / MAJ-4：分发器 schema 封闭在直接构造 payload 时不可依赖，
 * 服务层对 body 键集合独立收口——未知键一律拒绝，不做静默忽略）。
 */
const ALLOWED_BODY_KEYS: ReadonlySet<string> = new Set([
  'name',
  'type',
  'schedule',
  'eventKey',
  'promptTemplate',
  'filter',
  'delivery',
  'dedupe',
  'agent',
]);

/** 未知键 + create 模式禁键（enabled / webhook_token）错误收集。 */
function collectForbiddenKeyErrors(
  raw: Record<string, unknown>,
  isCreate: boolean,
  errors: string[],
): void {
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_BODY_KEYS.has(key)) errors.push(`字段 ${key} 不可由提案指定`);
  }
  if (isCreate) {
    if ('enabled' in raw) errors.push('字段 enabled 不可由提案指定（启停请使用启停操作）');
    if ('webhook_token' in raw) errors.push('字段 webhook_token 不可由提案指定');
  }
}

/**
 * 三个 JSON 字段的声明键集合与值类型（与工具 inputSchema 同源口径，MIN-4：
 * 服务层不只校验形状，还校验键集合与值类型——拒绝非声明键）。
 */
const JSON_FIELD_SCHEMAS: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  过滤条件: new Set(['field', 'op', 'value']),
  投递配置: new Set(['channelIds', 'deepLink']),
  去重配置: new Set(['cooldownSeconds', 'suppressDuplicate']),
});

export const SANITIZATION_FIDELITY_MESSAGE = '内容含疑似凭据或地址样式，无法原样保存';

/** 归一化后的触发器行值（即落库值；JSON 字段为规范化序列化文本）。 */
export interface NormalizedTrigger {
  name: string;
  type: TriggerType;
  schedule: string | null;
  event_key: string | null;
  filter: string;
  agent_id: number | null;
  prompt_template: string;
  delivery: string;
  dedupe: string;
}

export interface TriggerValidationDeps {
  /** 角色名 → 存在性（只读查询）。 */
  agentIdByName(name: string): number | null | undefined;
  /** 名称唯一性预检（生成时友好错误；数据库 UNIQUE 是最终仲裁）。 */
  nameTaken(name: string, excludeId?: number): boolean;
}

export interface TriggerValidationResult {
  ok: boolean;
  value?: NormalizedTrigger;
  errors?: string[];
  /** 名称（提案标题固定句式用；校验失败时为空串）。 */
  targetName?: string;
}

function hasInvisibleChars(value: string, allowLf = false): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    // M-9 终审返工（N2 口径，AC-08-5）：提示词模板放行换行 LF（0x0a），其余不可见字符仍拒。
    if (allowLf && code === 0x0a) continue;
    if (isInvisibleCodePoint(code)) return true;
  }
  return false;
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** JSON 字段值层：标量或标量数组（深度不超过契约可表达层，T3-04-2/3）。 */
function isScalar(value: unknown): boolean {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

/** m5 终审修复：值层校验导出复用（digestArgsOf 与普通创建同强度：标量/数组形状）。 */
export function jsonValueFieldErrors(field: string, value: unknown): string[] {
  return jsonFieldErrors(field, value);
}

/** m5 终审修复：规范化序列化导出复用（stableStringify + 4096 字节上限，digest 同口径）。 */
export function normalizeJsonValueField(field: string, value: unknown, errors: string[]): string {
  return normalizeJsonField(field, value, errors);
}

function jsonFieldErrors(field: string, value: unknown): string[] {
  if (value === undefined) return [];
  if (!plainObject(value)) return [`${field} 必须是 JSON 对象`];
  for (const key of Object.keys(value)) {
    if (JSON_FIELD_SCHEMAS[field] && !JSON_FIELD_SCHEMAS[field].has(key)) {
      return [`${field} 含未声明键「${key}」`];
    }
  }
  for (const [key, item] of Object.entries(value)) {
    if (plainObject(item))
      return [`${field}.${key} 的嵌套超过可表达深度（值只能是标量或标量数组）`];
    if (Array.isArray(item)) {
      if (!item.every(isScalar)) return [`${field}.${key} 数组元素只能是标量`];
      continue;
    }
    if (!isScalar(item)) return [`${field}.${key} 只能是标量或标量数组`];
  }
  return [];
}

/** 校验单个 JSON 字段并给出规范化序列化文本（省略 = 默认空对象）。 */
function normalizeJsonField(field: string, value: unknown, errors: string[]): string {
  if (value === undefined) return '{}';
  const text = stableStringify(value);
  if (Buffer.byteLength(text, 'utf8') > TRIGGER_JSON_FIELD_MAX_BYTES) {
    errors.push(`${field} 超出 ${TRIGGER_JSON_FIELD_MAX_BYTES} 字节上限`);
    return '{}';
  }
  return text;
}

/** 名称校验（trim 后非空、长度、不可见字符、唯一性生成时预检）。 */
function validateName(
  body: Record<string, unknown>,
  deps: TriggerValidationDeps,
  excludeId: number | undefined,
  errors: string[],
): string {
  const nameRaw = body.name;
  if (typeof nameRaw !== 'string') {
    errors.push('名称必须是非空字符串');
    return '';
  }
  const name = nameRaw.trim();
  if (name.length === 0) errors.push('名称不能为空');
  else if (name.length > TRIGGER_NAME_MAX) errors.push(`名称超过 ${TRIGGER_NAME_MAX} 字上限`);
  else if (hasInvisibleChars(nameRaw)) errors.push('名称含不可见字符');
  else if (deps.nameTaken(name, excludeId)) errors.push('已存在同名触发器');
  return name;
}

/** 类型解析与互斥校验（cron 必有 schedule 无 eventKey；event 反之；webhook 暂未开放）。 */
function validateTypePair(
  body: Record<string, unknown>,
  typeValue: unknown,
  errors: string[],
): { type: TriggerType | null; schedule: string | null; eventKey: string | null } {
  let type: TriggerType | null = null;
  if (typeValue === 'webhook') errors.push(WEBHOOK_TYPE_MESSAGE);
  else if (typeValue === 'cron' || typeValue === 'event') type = typeValue;
  else errors.push('类型只支持定时（cron）与事件（event）');
  const scheduleRaw = body.schedule;
  const eventKeyRaw = body.eventKey;
  let schedule: string | null = null;
  let eventKey: string | null = null;
  if (type === 'cron') {
    if (typeof scheduleRaw !== 'string' || scheduleRaw.trim() === '') {
      errors.push('定时触发器必须提供时间表达式');
    } else {
      schedule = scheduleRaw;
    }
    if (eventKeyRaw !== undefined) errors.push('事件键只适用于事件触发器');
  } else if (type === 'event') {
    if (eventKeyRaw === undefined) {
      errors.push('事件触发器必须提供事件键');
    } else if (typeof eventKeyRaw !== 'string' || eventKeyRaw.trim() === '') {
      errors.push('事件键必须是非空字符串');
    } else if (!EVENT_KEY_PATTERN.test(eventKeyRaw)) {
      errors.push('事件键只能包含小写字母、数字、下划线或点号，且不超过 64 字');
    } else if (!isKnownEventKey(eventKeyRaw)) {
      // 批 2（裁决二）：事件键必须在目录内（批 1「不校验存在性」翻转为创建/修改/启用校验）。
      errors.push('事件键不在事件目录内');
    } else {
      eventKey = eventKeyRaw;
    }
    if (scheduleRaw !== undefined) errors.push('时间表达式只适用于定时触发器');
  }
  return { type, schedule, eventKey };
}

/**
 * 提示词模板校验（非纯空白、长度上限、不可见字符、占位符白名单）。
 * M-9 终审返工：占位符校验前移到创建/修改（AC-08-2「未声明占位符在创建/修改时被拒」；
 * 事件键未知时按通用占位符白名单校验，目录外键另行由事件键校验拒绝）。
 */
function validatePromptTemplate(body: Record<string, unknown>, errors: string[]): string {
  const promptRaw = body.promptTemplate;
  if (typeof promptRaw !== 'string' || promptRaw.trim() === '') {
    errors.push('提示词模板不能为空');
    return '';
  }
  if (promptRaw.length > TRIGGER_PROMPT_MAX) {
    errors.push(`提示词模板超过 ${TRIGGER_PROMPT_MAX} 字上限`);
  }
  if (hasInvisibleChars(promptRaw, true)) errors.push('提示词模板含不可见字符（换行除外）');
  const placeholderError = validateTemplatePlaceholders(promptRaw, String(body.eventKey ?? ''));
  if (placeholderError) errors.push(placeholderError);
  return promptRaw;
}

/** 指定角色校验（角色名须存在；省略 = 自动）。 */
function validateAgent(
  body: Record<string, unknown>,
  deps: TriggerValidationDeps,
  errors: string[],
): number | null {
  const agentRaw = body.agent;
  if (agentRaw === undefined) return null;
  if (typeof agentRaw !== 'string' || agentRaw.trim() === '') {
    errors.push('指定角色必须是非空角色名');
    return null;
  }
  const found = deps.agentIdByName(agentRaw);
  if (found === null || found === undefined) {
    errors.push('指定的角色不存在');
    return null;
  }
  return Number(found);
}

/** 三个 JSON 字段：形状校验 + 体积上限 + 规范化序列化（省略存默认空对象，N3）。 */
function validateJsonFields(
  body: Record<string, unknown>,
  errors: string[],
): {
  filter: string;
  delivery: string;
  dedupe: string;
} {
  errors.push(
    ...jsonFieldErrors('过滤条件', body.filter),
    ...jsonFieldErrors('投递配置', body.delivery),
    ...jsonFieldErrors('去重配置', body.dedupe),
  );
  return {
    filter: normalizeJsonField('过滤条件', body.filter, errors),
    delivery: normalizeJsonField('投递配置', body.delivery, errors),
    dedupe: normalizeJsonField('去重配置', body.dedupe, errors),
  };
}

/**
 * 校验并归一化触发器入参（body 键下的字段集合）。
 * `mode=create` 校验全部字段并拒绝 enabled / webhook_token；`mode=update` 由调用方先与
 * 现值合并为完整 body（对用户原始入参的禁键检查在 domain 层），本函数做全字段校验。
 */
export function validateTriggerBody(
  body: Record<string, unknown>,
  deps: TriggerValidationDeps,
  options: {
    mode: 'create' | 'update';
    existingType?: TriggerType;
    excludeId?: number;
    /** 用户原始入参（update 时传入——对原始键集合做未知键 / 禁键检查；MAJ-4 / MIN-3）。 */
    rawBody?: Record<string, unknown>;
    /** 事件触发器的目录事件键（filter 字段白名单校验用；cron 类型省略）。 */
    eventKey?: string;
  },
): TriggerValidationResult {
  const errors: string[] = [];
  collectForbiddenKeyErrors(options.rawBody ?? body, options.mode === 'create', errors);

  const name = validateName(body, deps, options.excludeId, errors);
  const { type, schedule, eventKey } = validateTypePair(
    body,
    options.mode === 'create' ? body.type : options.existingType,
    errors,
  );
  const promptTemplate = validatePromptTemplate(body, errors);
  const json = validateJsonFields(body, errors);
  // 批 2（T-E-03）：filter 消费仅限事件触发器——field 必须在该事件键声明的可过滤字段内
  // （创建/修改时拒绝）；cron 类型 filter 无消费、仅形状校验（存储不消费）。
  if (type === 'event' && type !== null && typeof body.eventKey === 'string') {
    if (plainObject(body.filter) && typeof body.filter.field === 'string') {
      const allowedFields = filterableFieldNames(body.eventKey);
      if (!allowedFields.has(String(body.filter.field))) {
        errors.push('过滤条件 field 不在该事件键的可过滤字段内');
      }
    }
  }
  const agentId = validateAgent(body, deps, errors);
  if (errors.length > 0) return { ok: false, errors };
  if (type === null) return { ok: false, errors: ['校验失败'] };
  return {
    ok: true,
    targetName: name,
    value: {
      name,
      type,
      schedule: type === 'cron' ? schedule : null,
      event_key: type === 'event' ? eventKey : null,
      filter: json.filter,
      agent_id: agentId,
      prompt_template: promptTemplate,
      delivery: json.delivery,
      dedupe: json.dedupe,
    },
  };
}

/**
 * 保真断言（T3-03-3）：归一化入参经脱敏后必须与原值深度相等——
 * 触发器域内「脱敏改变内容」是拒绝而不是静默掩码；只作用于触发器四个工具，
 * 不改全局 sanitizeForStore 对 14 个既有工具的既有行为。
 */
export function assertSanitizationFidelity(args: Record<string, unknown>): string[] {
  const clean = sanitizeValue(args);
  return stableStringify(clean) === stableStringify(args) ? [] : [SANITIZATION_FIDELITY_MESSAGE];
}
