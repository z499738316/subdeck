/*
 * S4-24 C2：Legado / 阅读 3.x 书源文档解析与校验域（自 src/legado.js 纯搬移，
 * owner 为 src/legado.js 门面）。解析防线与 BASE 逐项一致：BOM 剥离、宽松 JSON、
 * wrapper 解包、5000 条上限、bookSourceUrl 非空 / 2048 / C0+DEL 拒绝、trim 后
 * 去重保首、http/https 校验、字段类型告警、header JSON / @js / <js> 表达式豁免。
 * 只做 JSON 解析、字段校验和按 bookSourceUrl 去重，不执行书源中的任何 JS 规则。
 */
import { HttpError } from '../../../infra/errors.js';
import { isPlainObject } from '../../../shared/object.js';
import { parseJsonDocument } from '../../tvbox/core/index.js';

export const LEGADO_BOOK_SOURCE_MAX = 5000;

const WRAPPER_KEYS = ['bookSources', 'sources', 'data', 'items'];
const BOOK_SOURCE_TYPES = new Set([0, 1, 2, 3]);
const BOOK_SOURCE_RULE_FIELDS = [
  'ruleSearch',
  'ruleExplore',
  'ruleBookInfo',
  'ruleToc',
  'ruleContent',
];
const BOOK_SOURCE_CORE_RULE_FIELDS = ['ruleSearch', 'ruleToc', 'ruleContent'];
const BOOK_SOURCE_STRING_FIELDS = [
  'bookSourceName',
  'bookSourceGroup',
  'bookSourceComment',
  'exploreUrl',
  'searchUrl',
  'loginUrl',
  'header',
];
const BOOK_SOURCE_NUMBER_FIELDS = ['weight', 'customOrder', 'lastUpdateTime', 'respondTime'];

type BookSourceParseState = {
  items: Record<string, unknown>[];
  seen: Set<string>;
  duplicates: number;
  missingName: number;
  invalidTypes: number;
  invalidUrls: number;
  invalidFields: number;
  invalidHeaders: number;
  missingRules: number;
  missingSearch: number;
  invalidUrlExamples: number[];
  invalidFieldExamples: number[];
  invalidHeaderExamples: number[];
  missingRuleExamples: number[];
  missingSearchExamples: number[];
};

type BookSourceDocumentStats = {
  bookSources: number;
  duplicates: number;
  missingName: number;
  invalidTypes: number;
  invalidUrls: number;
  invalidFields: number;
  invalidHeaders: number;
  missingRules: number;
  missingSearch: number;
};

type BookSourceDocumentResult = {
  items: Record<string, unknown>[];
  errors: string[];
  warnings: string[];
  stats: BookSourceDocumentStats;
};

/** 书源去重键（trimmed bookSourceUrl）；门面 mergeBookSources 复用同一实现，域内单副本。 */
export function sourceKey(item: unknown): string {
  // 边界：元素来自未校验的 JSON；属性读取方式与 base 的 item?.bookSourceUrl 一致。
  const view = item as { bookSourceUrl?: unknown } | null | undefined;
  return typeof view?.bookSourceUrl === 'string' ? view.bookSourceUrl.trim() : '';
}

function addExample(list: number[], value: number): void {
  if (list.length < 5 && !list.includes(value)) list.push(value);
}

function exampleText(list: number[]): string {
  return list.length ? `（例如第 ${list.join('、')} 个）` : '';
}

function isHttpUrl(value: string): boolean {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
}

/** Legado 的 header 既可以是 JSON 字符串，也可以是 @js: / <js> 脚本。 */
function isLegadoHeaderExpression(value: string): boolean {
  return /^\s*(?:@js\b|<js>)/i.test(value);
}

/** 从订阅 JSON 中取出书源数组；兼容数组、单个书源和常见包装字段。 */
function extractBookSourceList(parsed: unknown, label: string): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (!isPlainObject(parsed)) {
    throw new HttpError(400, `${label}必须是书源数组或单个书源对象`);
  }
  const singleKey = sourceKey(parsed);
  if (singleKey) return [parsed];
  for (const key of WRAPPER_KEYS) {
    if (Array.isArray(parsed[key])) return parsed[key];
  }
  throw new HttpError(400, `${label}中找不到书源数组`);
}

/** 初始化 items/seen、9 个计数器与 5 个示例数组的解析状态。 */
function initBookSourceStats(): BookSourceParseState {
  return {
    items: [],
    seen: new Set<string>(),
    duplicates: 0,
    missingName: 0,
    invalidTypes: 0,
    invalidUrls: 0,
    invalidFields: 0,
    invalidHeaders: 0,
    missingRules: 0,
    missingSearch: 0,
    invalidUrlExamples: [],
    invalidFieldExamples: [],
    invalidHeaderExamples: [],
    missingRuleExamples: [],
    missingSearchExamples: [],
  };
}

/** 元素对象性、bookSourceUrl 非空 / 2048 / 控制字符、去重保首、trim 规范化 clone、http/https 与缺名称。 */
function validateBookSourceIdentity(
  raw: unknown,
  index: number,
  state: BookSourceParseState,
  errors: string[],
): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) {
    errors.push(`第 ${index + 1} 个书源不是 JSON 对象`);
    return;
  }
  const url = sourceKey(raw);
  if (!url) {
    errors.push(`第 ${index + 1} 个书源缺少 bookSourceUrl`);
    return;
  }
  if (url.length > 2048) {
    errors.push(`第 ${index + 1} 个书源的 bookSourceUrl 超过 2048 个字符`);
    return;
  }
  const hasControlChar = /[\u0000-\u001f\u007f]/.test(url); // eslint-disable-line no-control-regex -- 有意拒绝书源 URL 中的 C0 控制字符和 DEL
  if (hasControlChar) {
    errors.push(`第 ${index + 1} 个书源的 bookSourceUrl 包含控制字符`);
    return;
  }
  if (state.seen.has(url)) {
    state.duplicates += 1;
    return;
  }
  state.seen.add(url);

  const item: Record<string, unknown> =
    url === raw.bookSourceUrl ? raw : { ...raw, bookSourceUrl: url };
  if (!isHttpUrl(url)) {
    state.invalidUrls += 1;
    addExample(state.invalidUrlExamples, index + 1);
  }

  const name = typeof item.bookSourceName === 'string' ? item.bookSourceName.trim() : '';
  if (!name) state.missingName += 1;
  return item;
}

/** 字符串 / 数字 / enabled / bookSourceType 字段类型校验与计数。 */
function validateBookSourceFieldTypes(
  item: Record<string, unknown>,
  index: number,
  state: BookSourceParseState,
): void {
  for (const field of BOOK_SOURCE_STRING_FIELDS) {
    const value = item[field];
    if (value !== undefined && value !== null && typeof value !== 'string') {
      state.invalidFields += 1;
      addExample(state.invalidFieldExamples, index + 1);
    }
  }
  for (const field of BOOK_SOURCE_NUMBER_FIELDS) {
    const value = item[field];
    if (value !== undefined && value !== null && typeof value !== 'number') {
      state.invalidFields += 1;
      addExample(state.invalidFieldExamples, index + 1);
    }
  }
  if (item.enabled !== undefined && item.enabled !== null && typeof item.enabled !== 'boolean') {
    state.invalidFields += 1;
    addExample(state.invalidFieldExamples, index + 1);
  }

  if (item.bookSourceType !== undefined && item.bookSourceType !== null) {
    const type = Number(item.bookSourceType);
    if (!Number.isInteger(type) || !BOOK_SOURCE_TYPES.has(type)) {
      state.invalidTypes += 1;
    }
  }
}

/** 规则字段对象性、核心规则缺失、searchUrl / ruleSearch 完整性与 header JSON / @js 校验。 */
function validateBookSourceRulesAndHeader(
  item: Record<string, unknown>,
  index: number,
  state: BookSourceParseState,
): void {
  let hasMissingCoreRule = false;
  let missingSearchUrl = false;
  const searchUrl = typeof item.searchUrl === 'string' ? item.searchUrl.trim() : '';
  for (const field of BOOK_SOURCE_RULE_FIELDS) {
    const value = item[field];
    if (value !== undefined && value !== null && !isPlainObject(value)) {
      state.invalidFields += 1;
      addExample(state.invalidFieldExamples, index + 1);
      if (BOOK_SOURCE_CORE_RULE_FIELDS.includes(field)) hasMissingCoreRule = true;
      continue;
    }
    if (
      BOOK_SOURCE_CORE_RULE_FIELDS.includes(field) &&
      (!isPlainObject(value) || Object.keys(value).length === 0)
    ) {
      hasMissingCoreRule = true;
    }
  }
  if (hasMissingCoreRule && item.enabled !== false) {
    state.missingRules += 1;
    addExample(state.missingRuleExamples, index + 1);
  }
  if (!searchUrl || !isPlainObject(item.ruleSearch) || Object.keys(item.ruleSearch).length === 0) {
    missingSearchUrl = true;
  }
  if (missingSearchUrl && item.enabled !== false) {
    state.missingSearch += 1;
    addExample(state.missingSearchExamples, index + 1);
  }

  if (typeof item.header === 'string' && item.header.trim()) {
    const header = item.header.trim();
    if (!isLegadoHeaderExpression(header)) {
      try {
        JSON.parse(header);
      } catch {
        state.invalidHeaders += 1;
        addExample(state.invalidHeaderExamples, index + 1);
      }
    }
  }
}

/** 按 BASE 块顺序拼装 8 类告警文案与示例采样。 */
function buildBookSourceWarnings(state: BookSourceParseState): string[] {
  const warnings: string[] = [];
  if (state.duplicates) {
    warnings.push(`有 ${state.duplicates} 个书源的 bookSourceUrl 重复，已保留第一次出现的书源`);
  }
  if (state.missingName) {
    warnings.push(`有 ${state.missingName} 个书源缺少 bookSourceName，客户端会显示为空白名称`);
  }
  if (state.invalidTypes) {
    warnings.push(
      `有 ${state.invalidTypes} 个书源的 bookSourceType 不是 0-3（0 文本、1 音频、2 图片、3 网络文件）`,
    );
  }
  if (state.invalidUrls) {
    warnings.push(
      `有 ${state.invalidUrls} 个书源的 bookSourceUrl 不是合法的 http/https 地址${exampleText(
        state.invalidUrlExamples,
      )}`,
    );
  }
  if (state.invalidFields) {
    warnings.push(
      `有 ${state.invalidFields} 处书源字段类型不符合预期（如 enabled 应为布尔、规则字段应为对象）${exampleText(
        state.invalidFieldExamples,
      )}`,
    );
  }
  if (state.invalidHeaders) {
    warnings.push(
      `有 ${state.invalidHeaders} 个书源的 header 不是标准 JSON，也不是 Legado 的 @js / <js> 表达式（Legado 可能仍能按宽松模式解析）${exampleText(
        state.invalidHeaderExamples,
      )}`,
    );
  }
  if (state.missingRules) {
    warnings.push(
      `有 ${state.missingRules} 个启用中的书源缺少 ruleSearch / ruleToc / ruleContent 对象${exampleText(
        state.missingRuleExamples,
      )}`,
    );
  }
  if (state.missingSearch) {
    warnings.push(
      `有 ${state.missingSearch} 个启用中的书源缺少完整搜索配置（searchUrl 与 ruleSearch），只能使用发现页${exampleText(
        state.missingSearchExamples,
      )}`,
    );
  }
  return warnings;
}

/**
 * 解析并校验书源文档。
 * - 单对象会自动包成数组；
 * - 每个元素必须是对象且带非空 bookSourceUrl；
 * - 同一文档内按 bookSourceUrl 去重，保留第一次出现的书源。
 */
export function parseBookSourceDocument(
  text: unknown,
  label = '书源配置',
): BookSourceDocumentResult {
  const source = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .trim();
  if (!source) throw new HttpError(400, `${label}为空`);

  let parsed: ReturnType<typeof parseJsonDocument>;
  try {
    parsed = parseJsonDocument(source, label);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    // 异常对象边界：非 HttpError 时只读取既有 message 文案，与 base 的 `${err.message}` 一致。
    const message = (err as { message?: unknown }).message;
    throw new HttpError(400, `${label}不是合法 JSON：${message}`);
  }

  const rawList = extractBookSourceList(parsed, label);
  const errors: string[] = [];
  if (rawList.length > LEGADO_BOOK_SOURCE_MAX) {
    errors.push(`${label}最多包含 ${LEGADO_BOOK_SOURCE_MAX} 个书源`);
  }

  const state = initBookSourceStats();
  for (const [index, raw] of rawList.slice(0, LEGADO_BOOK_SOURCE_MAX).entries()) {
    const item = validateBookSourceIdentity(raw, index, state, errors);
    if (!item) continue;
    validateBookSourceFieldTypes(item, index, state);
    validateBookSourceRulesAndHeader(item, index, state);
    state.items.push(item);
  }

  return {
    items: state.items,
    errors,
    warnings: buildBookSourceWarnings(state),
    stats: {
      bookSources: state.items.length,
      duplicates: state.duplicates,
      missingName: state.missingName,
      invalidTypes: state.invalidTypes,
      invalidUrls: state.invalidUrls,
      invalidFields: state.invalidFields,
      invalidHeaders: state.invalidHeaders,
      missingRules: state.missingRules,
      missingSearch: state.missingSearch,
    },
  };
}
