/*
 * S4-24 C2：Legado / 阅读 3.x 文本规则（replace / toc）解析、归一化与 ID 唯一化
 * 域（自 src/legado-rules.js 纯搬移，owner 为 src/legado-rules.js 门面）。
 * 校验防线与 BASE 逐项一致：必填与旧字段别名、包装字段解包、5000 条上限、
 * isRegex 未转义竖线结尾拒绝、timeoutMillisecond clamp、按规则内容去重保首、
 * 9e12 保留段 ID 唯一化。Sub-Deck 只负责 JSON 结构校验、去重和 ID 唯一化，
 * 不执行规则本身。
 */
import { HttpError } from '../../../infra/errors.js';
import { isPlainObject } from '../../../shared/object.js';
import { parseJsonDocument } from '../../tvbox/core/index.js';

export const LEGADO_RULE_TYPE_REPLACE = 'replace';
export const LEGADO_RULE_TYPE_TOC = 'toc';
export const RULE_TYPE_PROXY = 'proxy';
export const RULE_TYPES: string[] = [
  RULE_TYPE_PROXY,
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
];
export const LEGADO_RULE_TYPES: string[] = [LEGADO_RULE_TYPE_REPLACE, LEGADO_RULE_TYPE_TOC];

export const LEGADO_RULE_MAX = 5000;
/* 缺失/重复 ID 时使用的保留段，避免与 Legado 以毫秒时间戳生成的 ID 冲突。 */
export const LEGADO_RULE_FALLBACK_ID_BASE = 9_000_000_000_000;

const WRAPPER_KEYS = {
  [LEGADO_RULE_TYPE_REPLACE]: ['replaceRules', 'replaceRule', 'rules', 'data', 'items'],
  [LEGADO_RULE_TYPE_TOC]: ['txtTocRules', 'txtTocRule', 'tocRules', 'rules', 'data', 'items'],
};

const REQUIRED_FIELD = {
  [LEGADO_RULE_TYPE_REPLACE]: 'pattern',
  [LEGADO_RULE_TYPE_TOC]: 'rule',
};

/* 兼容旧版字段名：替换规则早期用 regex，目录规则新版用 chapterRule。 */
const REQUIRED_FIELD_ALIASES = {
  [LEGADO_RULE_TYPE_REPLACE]: ['pattern', 'regex'],
  [LEGADO_RULE_TYPE_TOC]: ['chapterRule', 'volumeRule', 'rule'],
};

type LegadoRuleType = typeof LEGADO_RULE_TYPE_REPLACE | typeof LEGADO_RULE_TYPE_TOC;

type NormalizedReplaceRule = {
  id: number;
  name: string;
  group: string;
  pattern: string;
  replacement: string;
  scope: string;
  scopeTitle: boolean;
  scopeContent: boolean;
  excludeScope: string;
  isEnabled: boolean;
  isRegex: boolean;
  timeoutMillisecond: number;
  order: number;
  [key: string]: unknown;
};

type NormalizedTocRule = {
  id: number;
  name: string;
  rule: string;
  volumeRule: string;
  example: string;
  serialNumber: number;
  enable: boolean;
  [key: string]: unknown;
};

export type ParsedRuleItem = NormalizedReplaceRule | NormalizedTocRule;

type RuleParseState = {
  errors: string[];
  items: ParsedRuleItem[];
  seen: Set<string>;
  duplicates: number;
  missingName: number;
  skippedDisabled: number;
};

type LegadoRuleDocumentStats = {
  rules: number;
  duplicates: number;
  missingName: number;
};

type LegadoRuleDocumentResult = {
  items: ParsedRuleItem[];
  errors: string[];
  warnings: string[];
  stats: LegadoRuleDocumentStats;
};

export function isLegadoRuleType(ruleType: unknown): boolean {
  return typeof ruleType === 'string' && LEGADO_RULE_TYPES.includes(ruleType);
}

export function normalizeRuleType(value: unknown, fallback: string = RULE_TYPE_PROXY): string {
  return typeof value === 'string' && RULE_TYPES.includes(value) ? value : fallback;
}

export function legadoRuleLabel(ruleType: unknown): string {
  return ruleType === LEGADO_RULE_TYPE_REPLACE
    ? '书源净化规则'
    : ruleType === LEGADO_RULE_TYPE_TOC
      ? '书源目录规则'
      : '代理规则';
}

function asString(value: unknown, fallback: string = ''): string {
  return typeof value === 'string'
    ? value
    : value === undefined || value === null
      ? fallback
      : String(value);
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asInteger(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : fallback;
}

/** 从导入内容中取出规则数组；兼容数组、单条规则和常见包装字段。 */
function extractRuleList(parsed: unknown, ruleType: LegadoRuleType, label: string): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (!isPlainObject(parsed)) {
    throw new HttpError(400, `${label}必须是规则数组或单条规则对象`);
  }
  const required = REQUIRED_FIELD[ruleType];
  if (
    (REQUIRED_FIELD_ALIASES[ruleType] || [required]).some((key) => {
      const value = parsed[key];
      return typeof value === 'string' && value.trim();
    })
  ) {
    return [parsed];
  }
  for (const key of WRAPPER_KEYS[ruleType] || []) {
    if (Array.isArray(parsed[key])) return parsed[key];
  }
  throw new HttpError(400, `${label}中找不到规则数组`);
}

function normalizeReplaceRule(raw: Record<string, unknown>): NormalizedReplaceRule {
  const modernPattern = asString(raw.pattern).trim();
  const pattern = modernPattern || asString(raw.regex).trim();
  // 旧版 regex 字段未声明 isRegex 时，Legado 按字面量处理；新版 pattern 默认按正则处理。
  const isRegex = asBoolean(raw.isRegex ?? raw.isregex, Boolean(modernPattern));
  return {
    id: asInteger(raw.id, 0),
    name: asString(raw.name ?? raw.replaceSummary).trim(),
    group: asString(raw.group).trim(),
    pattern,
    replacement: asString(raw.replacement),
    scope: asString(raw.scope ?? raw.useTo).trim(),
    scopeTitle: asBoolean(raw.scopeTitle, false),
    scopeContent: asBoolean(raw.scopeContent, true),
    excludeScope: asString(raw.excludeScope).trim(),
    isEnabled: asBoolean(raw.isEnabled ?? raw.enable, true),
    isRegex,
    timeoutMillisecond: Math.min(60000, Math.max(0, asInteger(raw.timeoutMillisecond, 3000))),
    order: asInteger(raw.order ?? raw.sortOrder ?? raw.serialNumber, 0),
  };
}

function normalizeTocRule(raw: Record<string, unknown>): NormalizedTocRule {
  return {
    id: asInteger(raw.id, 0),
    name: asString(raw.name).trim(),
    // 新版 Legado 使用 chapterRule，旧版使用 rule；输出统一为旧版也能识别的 rule。
    rule: asString(raw.chapterRule).trim() || asString(raw.rule).trim(),
    volumeRule: asString(raw.volumeRule).trim(),
    example: asString(raw.example),
    serialNumber: asInteger(raw.serialNumber ?? raw.order, -1),
    enable: asBoolean(raw.enable ?? raw.isEnabled, true),
  };
}

/** 规则的去重键：字段完全一致的两条规则对 Legado 没有额外意义。 */
export function legadoRuleKey(item: Record<string, unknown>, ruleType: string): string {
  if (ruleType === LEGADO_RULE_TYPE_REPLACE) {
    return JSON.stringify([
      item.pattern,
      item.replacement,
      item.scope,
      item.scopeTitle,
      item.scopeContent,
      item.excludeScope,
      item.isRegex,
    ]);
  }
  return JSON.stringify([item.rule, item.volumeRule || '']);
}

/**
 * 保证规则 ID 是唯一正整数。
 *
 * Legado 的 DAO 使用 OnConflictStrategy.REPLACE，重复 ID 会互相覆盖；
 * 缺失 ID 时它又会用当前毫秒时间戳，批量导入同一毫秒内同样会冲突。
 * 因此这里始终补齐 ID，并给缺失/重复项分配 9e12 保留段。
 */
export function ensureUniqueRuleIds(items: Record<string, unknown>[]): Record<string, unknown>[] {
  const used = new Set<number>();
  let fallback = LEGADO_RULE_FALLBACK_ID_BASE;
  for (const item of items) {
    let id: number | null = Number(item.id);
    if (!Number.isSafeInteger(id) || id <= 0) id = null;
    if (id !== null && !used.has(id)) {
      used.add(id);
      item.id = id;
      continue;
    }
    while (used.has(fallback)) fallback += 1;
    item.id = fallback;
    used.add(fallback);
    fallback += 1;
  }
  return items;
}

/** 元素对象性、normalize 分派、必填缺失 / 卷规则保留 / 停用空规则跳过、竖线结尾、缺名称与内容去重。 */
function validateRuleEntry(
  raw: unknown,
  index: number,
  ruleType: LegadoRuleType,
  state: RuleParseState,
): NormalizedReplaceRule | NormalizedTocRule | undefined {
  if (!isPlainObject(raw)) {
    state.errors.push(`第 ${index + 1} 条规则不是 JSON 对象`);
    return;
  }
  const item =
    ruleType === LEGADO_RULE_TYPE_REPLACE ? normalizeReplaceRule(raw) : normalizeTocRule(raw);
  if (!item[REQUIRED_FIELD[ruleType]]) {
    // 新版 Legado 允许只有 volumeRule 的卷规则；两者都为空的停用条目通常是导出工具留下的占位符。
    if (ruleType === LEGADO_RULE_TYPE_TOC && item.volumeRule) {
      // 保留卷规则。
    } else if (ruleType === LEGADO_RULE_TYPE_TOC && item.enable === false) {
      state.skippedDisabled += 1;
      return;
    } else {
      state.errors.push(
        `第 ${index + 1} 条规则缺少 ${
          ruleType === LEGADO_RULE_TYPE_TOC ? 'rule / chapterRule' : REQUIRED_FIELD[ruleType]
        }`,
      );
      return;
    }
  }
  if (ruleType === LEGADO_RULE_TYPE_REPLACE) {
    // 边界：item 由同一 ruleType 分派 normalize 得到；判等后按 replace 归一化视图读取。
    const replaceRule = item as NormalizedReplaceRule;
    if (replaceRule.isRegex && /(^|[^\\])\|$/.test(replaceRule.pattern)) {
      state.errors.push(`第 ${index + 1} 条规则的正则以未转义的 | 结尾，Legado 会判定为无效`);
      return;
    }
  }
  if (!item.name) state.missingName += 1;

  const key = legadoRuleKey(item, ruleType);
  if (state.seen.has(key)) {
    state.duplicates += 1;
    return;
  }
  state.seen.add(key);
  return item;
}

/**
 * 解析并校验 Legado 文本规则文档。
 * - 单条规则会自动包成数组；
 * - replace 必填 pattern，toc 必填 rule；
 * - 同一文档内按规则内容去重，保留第一次出现的规则。
 */
export function parseLegadoRuleDocument(
  text: unknown,
  ruleType: unknown,
): LegadoRuleDocumentResult {
  if (!isLegadoRuleType(ruleType)) {
    throw new HttpError(400, '未知的 Legado 规则类型');
  }
  // 前置 isLegadoRuleType 守卫；类型层收窄，运行期仍是原值。
  const kind = ruleType as LegadoRuleType;
  const label = legadoRuleLabel(kind);
  const source = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .trim();
  if (!source) throw new HttpError(400, `${label}内容为空`);

  let parsed: ReturnType<typeof parseJsonDocument>;
  try {
    parsed = parseJsonDocument(source, label);
  } catch (err) {
    // 内容来自用户提交或第三方导入；异常对象边界，只读取既有 message 文案（同 base）。
    const message = (err as { message?: string }).message;
    throw new HttpError(400, message || `${label}不是合法 JSON`);
  }

  const rawList = extractRuleList(parsed, kind, label);
  const errors: string[] = [];
  const warnings: string[] = [];
  if (rawList.length > LEGADO_RULE_MAX) {
    errors.push(`${label}最多包含 ${LEGADO_RULE_MAX} 条`);
  }

  const items: ParsedRuleItem[] = [];
  const seen = new Set<string>();
  const state = { errors, items, seen, duplicates: 0, missingName: 0, skippedDisabled: 0 };
  for (const [index, raw] of rawList.slice(0, LEGADO_RULE_MAX).entries()) {
    const item = validateRuleEntry(raw, index, kind, state);
    if (item) items.push(item);
  }

  ensureUniqueRuleIds(items);

  if (state.duplicates) {
    warnings.push(`有 ${state.duplicates} 条规则内容重复，已保留第一次出现的规则`);
  }
  if (state.missingName) {
    warnings.push(`有 ${state.missingName} 条规则缺少名称，客户端会显示为空白名称`);
  }
  if (state.skippedDisabled) {
    warnings.push(`有 ${state.skippedDisabled} 条停用的空规则已跳过`);
  }

  return {
    items,
    errors,
    warnings,
    stats: { rules: items.length, duplicates: state.duplicates, missingName: state.missingName },
  };
}
