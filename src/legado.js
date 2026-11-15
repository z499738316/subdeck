import { HttpError } from './errors.js';
import { parseJsonDocument } from './tvbox.js';

/**
 * Legado / 阅读 3.x 书源。
 *
 * 一个书源是一条 JSON 对象，必填 bookSourceUrl（同时作为唯一标识和相对请求
 * 地址的基址）；订阅地址通常返回书源对象数组。Sub-Deck 只做 JSON 解析、
 * 字段校验和按 bookSourceUrl 去重，不执行书源中的任何 JS 规则。
 */

export const LEGADO_BOOK_SOURCE_KIND = 'legado_book_source';
export const LEGADO_BOOK_SOURCE_MAX = 5000;
export const LEGADO_BOOK_SOURCE_CONTENT_TYPE = 'application/json; charset=utf-8';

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
const BOOK_SOURCE_NUMBER_FIELDS = [
  'weight',
  'customOrder',
  'lastUpdateTime',
  'respondTime',
];

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sourceKey(item) {
  return typeof item?.bookSourceUrl === 'string' ? item.bookSourceUrl.trim() : '';
}

function addExample(list, value) {
  if (list.length < 5 && !list.includes(value)) list.push(value);
}

function exampleText(list) {
  return list.length ? `（例如第 ${list.join('、')} 个）` : '';
}

function isHttpUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    Boolean(parsed.hostname)
  );
}

/** Legado 的 header 既可以是 JSON 字符串，也可以是 @js: / <js> 脚本。 */
function isLegadoHeaderExpression(value) {
  return /^\s*(?:@js\b|<js>)/i.test(value);
}

/** 从订阅 JSON 中取出书源数组；兼容数组、单个书源和常见包装字段。 */
function extractBookSourceList(parsed, label) {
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

/**
 * 解析并校验书源文档。
 * - 单对象会自动包成数组；
 * - 每个元素必须是对象且带非空 bookSourceUrl；
 * - 同一文档内按 bookSourceUrl 去重，保留第一次出现的书源。
 */
export function parseBookSourceDocument(text, label = '书源配置') {
  const source = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!source) throw new HttpError(400, `${label}为空`);

  let parsed;
  try {
    parsed = parseJsonDocument(source, label);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, `${label}不是合法 JSON：${err.message}`);
  }

  const rawList = extractBookSourceList(parsed, label);
  const errors = [];
  const warnings = [];
  if (rawList.length > LEGADO_BOOK_SOURCE_MAX) {
    errors.push(`${label}最多包含 ${LEGADO_BOOK_SOURCE_MAX} 个书源`);
  }

  const items = [];
  const seen = new Set();
  let duplicates = 0;
  let missingName = 0;
  let invalidTypes = 0;
  let invalidUrls = 0;
  let invalidFields = 0;
  let invalidHeaders = 0;
  let missingRules = 0;
  let missingSearch = 0;
  const invalidUrlExamples = [];
  const invalidFieldExamples = [];
  const invalidHeaderExamples = [];
  const missingRuleExamples = [];
  const missingSearchExamples = [];

  for (const [index, raw] of rawList.slice(0, LEGADO_BOOK_SOURCE_MAX).entries()) {
    if (!isPlainObject(raw)) {
      errors.push(`第 ${index + 1} 个书源不是 JSON 对象`);
      continue;
    }
    const url = sourceKey(raw);
    if (!url) {
      errors.push(`第 ${index + 1} 个书源缺少 bookSourceUrl`);
      continue;
    }
    if (url.length > 2048) {
      errors.push(`第 ${index + 1} 个书源的 bookSourceUrl 超过 2048 个字符`);
      continue;
    }
    if (/[\u0000-\u001f\u007f]/.test(url)) { // eslint-disable-line no-control-regex -- 有意拒绝书源 URL 中的 C0 控制字符和 DEL
      errors.push(`第 ${index + 1} 个书源的 bookSourceUrl 包含控制字符`);
      continue;
    }
    if (seen.has(url)) {
      duplicates += 1;
      continue;
    }
    seen.add(url);

    const item = url === raw.bookSourceUrl ? raw : { ...raw, bookSourceUrl: url };
    if (!isHttpUrl(url)) {
      invalidUrls += 1;
      addExample(invalidUrlExamples, index + 1);
    }

    const name =
      typeof item.bookSourceName === 'string' ? item.bookSourceName.trim() : '';
    if (!name) missingName += 1;

    for (const field of BOOK_SOURCE_STRING_FIELDS) {
      const value = item[field];
      if (value !== undefined && value !== null && typeof value !== 'string') {
        invalidFields += 1;
        addExample(invalidFieldExamples, index + 1);
      }
    }
    for (const field of BOOK_SOURCE_NUMBER_FIELDS) {
      const value = item[field];
      if (value !== undefined && value !== null && typeof value !== 'number') {
        invalidFields += 1;
        addExample(invalidFieldExamples, index + 1);
      }
    }
    if (
      item.enabled !== undefined &&
      item.enabled !== null &&
      typeof item.enabled !== 'boolean'
    ) {
      invalidFields += 1;
      addExample(invalidFieldExamples, index + 1);
    }

    if (item.bookSourceType !== undefined && item.bookSourceType !== null) {
      const type = Number(item.bookSourceType);
      if (!Number.isInteger(type) || !BOOK_SOURCE_TYPES.has(type)) {
        invalidTypes += 1;
      }
    }

    let hasMissingCoreRule = false;
    let missingSearchUrl = false;
    const searchUrl =
      typeof item.searchUrl === 'string' ? item.searchUrl.trim() : '';
    for (const field of BOOK_SOURCE_RULE_FIELDS) {
      const value = item[field];
      if (value !== undefined && value !== null && !isPlainObject(value)) {
        invalidFields += 1;
        addExample(invalidFieldExamples, index + 1);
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
      missingRules += 1;
      addExample(missingRuleExamples, index + 1);
    }
    if (!searchUrl || !isPlainObject(item.ruleSearch) || Object.keys(item.ruleSearch).length === 0) {
      missingSearchUrl = true;
    }
    if (missingSearchUrl && item.enabled !== false) {
      missingSearch += 1;
      addExample(missingSearchExamples, index + 1);
    }

    if (typeof item.header === 'string' && item.header.trim()) {
      const header = item.header.trim();
      if (!isLegadoHeaderExpression(header)) {
        try {
          JSON.parse(header);
        } catch {
          invalidHeaders += 1;
          addExample(invalidHeaderExamples, index + 1);
        }
      }
    }

    items.push(item);
  }

  if (duplicates) {
    warnings.push(
      `有 ${duplicates} 个书源的 bookSourceUrl 重复，已保留第一次出现的书源`
    );
  }
  if (missingName) {
    warnings.push(`有 ${missingName} 个书源缺少 bookSourceName，客户端会显示为空白名称`);
  }
  if (invalidTypes) {
    warnings.push(
      `有 ${invalidTypes} 个书源的 bookSourceType 不是 0-3（0 文本、1 音频、2 图片、3 网络文件）`
    );
  }
  if (invalidUrls) {
    warnings.push(
      `有 ${invalidUrls} 个书源的 bookSourceUrl 不是合法的 http/https 地址${exampleText(
        invalidUrlExamples
      )}`
    );
  }
  if (invalidFields) {
    warnings.push(
      `有 ${invalidFields} 处书源字段类型不符合预期（如 enabled 应为布尔、规则字段应为对象）${exampleText(
        invalidFieldExamples
      )}`
    );
  }
  if (invalidHeaders) {
    warnings.push(
      `有 ${invalidHeaders} 个书源的 header 不是标准 JSON，也不是 Legado 的 @js / <js> 表达式（Legado 可能仍能按宽松模式解析）${exampleText(
        invalidHeaderExamples
      )}`
    );
  }
  if (missingRules) {
    warnings.push(
      `有 ${missingRules} 个启用中的书源缺少 ruleSearch / ruleToc / ruleContent 对象${exampleText(
        missingRuleExamples
      )}`
    );
  }
  if (missingSearch) {
    warnings.push(
      `有 ${missingSearch} 个启用中的书源缺少完整搜索配置（searchUrl 与 ruleSearch），只能使用发现页${exampleText(
        missingSearchExamples
      )}`
    );
  }

  return {
    items,
    errors,
    warnings,
    stats: {
      bookSources: items.length,
      duplicates,
      missingName,
      invalidTypes,
      invalidUrls,
      invalidFields,
      invalidHeaders,
      missingRules,
      missingSearch,
    },
  };
}

/** 输出 Legado 可直接导入的格式化 JSON 数组。 */
export function stringifyBookSources(items) {
  return `${JSON.stringify(Array.isArray(items) ? items : [], null, 2)}\n`;
}

/** 合并多个书源资源：按资源顺序收集，重复 bookSourceUrl 保留最先出现的书源。 */
export function mergeBookSources(resources, { label = '书源订阅' } = {}) {
  const merged = [];
  const seen = new Set();
  const included = [];
  const skipped = [];
  let duplicates = 0;
  let lastModified = 0;

  for (const resource of resources) {
    if (!resource || resource.kind !== LEGADO_BOOK_SOURCE_KIND) continue;
    if (!resource.enabled) {
      skipped.push({ name: resource.name, reason: '已停用' });
      continue;
    }
    const resourceUpdated = Date.parse(resource.updatedAt || '') || 0;
    if (resourceUpdated > lastModified) lastModified = resourceUpdated;

    let parsed;
    try {
      parsed = parseBookSourceDocument(resource.content, `书源「${resource.name}」`);
    } catch (err) {
      skipped.push({ name: resource.name, reason: err.message || '内容无法解析' });
      continue;
    }
    if (parsed.errors.length) {
      skipped.push({ name: resource.name, reason: parsed.errors[0] });
      continue;
    }

    let added = 0;
    for (const item of parsed.items) {
      const key = sourceKey(item);
      if (seen.has(key)) {
        duplicates += 1;
        continue;
      }
      seen.add(key);
      merged.push(item);
      added += 1;
    }
    included.push({ name: resource.name, bookSources: added });
  }

  if (!merged.length) {
    const reason = skipped.length
      ? `${label}没有可用书源：${skipped.map((item) => `${item.name}（${item.reason}）`).join('、')}`
      : `${label}中没有启用中的书源`;
    throw new HttpError(502, reason, { skipped });
  }

  return {
    content: stringifyBookSources(merged),
    contentType: LEGADO_BOOK_SOURCE_CONTENT_TYPE,
    lastModified,
    stats: {
      resources: included.length,
      bookSources: merged.length,
      duplicates,
      skipped: skipped.length,
    },
    included,
    skipped,
  };
}
