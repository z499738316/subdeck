import { HttpError } from './errors.js';
import { parseJsonDocument } from './tvbox.js';

/**
 * Legado / 阅读 3.x 的文本规则。
 *
 * - replace：替换净化规则（Legado ReplaceRule），用于书源正文净化；
 * - toc：TXT 目录规则（Legado TxtTocRule），用于识别本地 TXT 的章节。
 *
 * 两类规则都通过 legado://import/... 导入，订阅地址返回 JSON 数组。
 * Sub-Deck 只负责 JSON 结构校验、去重和 ID 唯一化，不执行规则本身。
 */

export const LEGADO_RULE_TYPE_REPLACE = 'replace';
export const LEGADO_RULE_TYPE_TOC = 'toc';
export const RULE_TYPE_PROXY = 'proxy';
export const RULE_TYPES = [
  RULE_TYPE_PROXY,
  LEGADO_RULE_TYPE_REPLACE,
  LEGADO_RULE_TYPE_TOC,
];
export const LEGADO_RULE_TYPES = [LEGADO_RULE_TYPE_REPLACE, LEGADO_RULE_TYPE_TOC];

export const LEGADO_RULE_CONTENT_TYPE = 'application/json; charset=utf-8';
export const LEGADO_RULE_MAX = 5000;
/* 缺失/重复 ID 时使用的保留段，避免与 Legado 以毫秒时间戳生成的 ID 冲突。 */
export const LEGADO_RULE_FALLBACK_ID_BASE = 9_000_000_000_000;

const WRAPPER_KEYS = {
  [LEGADO_RULE_TYPE_REPLACE]: [
    'replaceRules',
    'replaceRule',
    'rules',
    'data',
    'items',
  ],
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

export function isLegadoRuleType(ruleType) {
  return LEGADO_RULE_TYPES.includes(ruleType);
}

export function normalizeRuleType(value, fallback = RULE_TYPE_PROXY) {
  return RULE_TYPES.includes(value) ? value : fallback;
}

export function legadoRuleLabel(ruleType) {
  return ruleType === LEGADO_RULE_TYPE_REPLACE
    ? '书源净化规则'
    : ruleType === LEGADO_RULE_TYPE_TOC
      ? '书源目录规则'
      : '代理规则';
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asString(value, fallback = '') {
  return typeof value === 'string' ? value : value === undefined || value === null ? fallback : String(value);
}

function asBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function asInteger(value, fallback) {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : fallback;
}

/** 从导入内容中取出规则数组；兼容数组、单条规则和常见包装字段。 */
function extractRuleList(parsed, ruleType, label) {
  if (Array.isArray(parsed)) return parsed;
  if (!isPlainObject(parsed)) {
    throw new HttpError(400, `${label}必须是规则数组或单条规则对象`);
  }
  const required = REQUIRED_FIELD[ruleType];
  if (
    (REQUIRED_FIELD_ALIASES[ruleType] || [required]).some(
      (key) => typeof parsed[key] === 'string' && parsed[key].trim()
    )
  ) {
    return [parsed];
  }
  for (const key of WRAPPER_KEYS[ruleType] || []) {
    if (Array.isArray(parsed[key])) return parsed[key];
  }
  throw new HttpError(400, `${label}中找不到规则数组`);
}

function normalizeReplaceRule(raw) {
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
    timeoutMillisecond: Math.min(
      60000,
      Math.max(0, asInteger(raw.timeoutMillisecond, 3000))
    ),
    order: asInteger(raw.order ?? raw.sortOrder ?? raw.serialNumber, 0),
  };
}

function normalizeTocRule(raw) {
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
export function legadoRuleKey(item, ruleType) {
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
export function ensureUniqueRuleIds(items) {
  const used = new Set();
  let fallback = LEGADO_RULE_FALLBACK_ID_BASE;
  for (const item of items) {
    let id = Number(item.id);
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

/**
 * 解析并校验 Legado 文本规则文档。
 * - 单条规则会自动包成数组；
 * - replace 必填 pattern，toc 必填 rule；
 * - 同一文档内按规则内容去重，保留第一次出现的规则。
 */
export function parseLegadoRuleDocument(text, ruleType) {
  if (!isLegadoRuleType(ruleType)) {
    throw new HttpError(400, '未知的 Legado 规则类型');
  }
  const label = legadoRuleLabel(ruleType);
  const source = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!source) throw new HttpError(400, `${label}内容为空`);

  let parsed;
  try {
    parsed = parseJsonDocument(source, label);
  } catch (err) {
    // 内容来自用户提交或第三方导入；语法错误属于输入问题，不是上游故障。
    throw new HttpError(400, err.message || `${label}不是合法 JSON`);
  }

  const rawList = extractRuleList(parsed, ruleType, label);
  const errors = [];
  const warnings = [];
  if (rawList.length > LEGADO_RULE_MAX) {
    errors.push(`${label}最多包含 ${LEGADO_RULE_MAX} 条`);
  }

  const items = [];
  const seen = new Set();
  let duplicates = 0;
  let missingName = 0;
  let skippedDisabled = 0;

  for (const [index, raw] of rawList.slice(0, LEGADO_RULE_MAX).entries()) {
    if (!isPlainObject(raw)) {
      errors.push(`第 ${index + 1} 条规则不是 JSON 对象`);
      continue;
    }
    const item =
      ruleType === LEGADO_RULE_TYPE_REPLACE
        ? normalizeReplaceRule(raw)
        : normalizeTocRule(raw);
    if (!item[REQUIRED_FIELD[ruleType]]) {
      // 新版 Legado 允许只有 volumeRule 的卷规则；两者都为空的停用条目通常是导出工具留下的占位符。
      if (ruleType === LEGADO_RULE_TYPE_TOC && item.volumeRule) {
        // 保留卷规则。
      } else if (ruleType === LEGADO_RULE_TYPE_TOC && item.enable === false) {
        skippedDisabled += 1;
        continue;
      } else {
        errors.push(
          `第 ${index + 1} 条规则缺少 ${
            ruleType === LEGADO_RULE_TYPE_TOC ? 'rule / chapterRule' : REQUIRED_FIELD[ruleType]
          }`
        );
        continue;
      }
    }
    if (ruleType === LEGADO_RULE_TYPE_REPLACE) {
      if (item.isRegex && /(^|[^\\])\|$/.test(item.pattern)) {
        errors.push(`第 ${index + 1} 条规则的正则以未转义的 | 结尾，Legado 会判定为无效`);
        continue;
      }
    }
    if (!item.name) missingName += 1;

    const key = legadoRuleKey(item, ruleType);
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    items.push(item);
  }

  ensureUniqueRuleIds(items);

  if (duplicates) {
    warnings.push(`有 ${duplicates} 条规则内容重复，已保留第一次出现的规则`);
  }
  if (missingName) {
    warnings.push(`有 ${missingName} 条规则缺少名称，客户端会显示为空白名称`);
  }
  if (skippedDisabled) {
    warnings.push(`有 ${skippedDisabled} 条停用的空规则已跳过`);
  }

  return {
    items,
    errors,
    warnings,
    stats: {
      rules: items.length,
      duplicates,
      missingName,
    },
  };
}

/** 输出 Legado 可直接导入的格式化 JSON 数组。 */
export function stringifyLegadoRules(items) {
  return `${JSON.stringify(Array.isArray(items) ? items : [], null, 2)}\n`;
}

/** 合并多个同子类型的规则资源，并重新分配唯一 ID。 */
export function mergeLegadoRules(resources, ruleType, { label = '规则聚合' } = {}) {
  if (!isLegadoRuleType(ruleType)) {
    throw new HttpError(400, '未知的 Legado 规则类型');
  }
  const merged = [];
  const seen = new Set();
  const included = [];
  const skipped = [];
  let duplicates = 0;
  let lastModified = 0;

  for (const resource of resources) {
    if (!resource || resource.kind !== 'rules') continue;
    if (resource.ruleType !== ruleType) {
      skipped.push({ name: resource.name, reason: '规则子类型不一致' });
      continue;
    }
    if (!resource.enabled) {
      skipped.push({ name: resource.name, reason: '已停用' });
      continue;
    }
    const resourceUpdated = Date.parse(resource.updatedAt || '') || 0;
    if (resourceUpdated > lastModified) lastModified = resourceUpdated;

    let parsed;
    try {
      parsed = parseLegadoRuleDocument(resource.content, ruleType);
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
      const key = legadoRuleKey(item, ruleType);
      if (seen.has(key)) {
        duplicates += 1;
        continue;
      }
      seen.add(key);
      merged.push(item);
      added += 1;
    }
    included.push({ name: resource.name, rules: added });
  }

  if (!merged.length) {
    const reason = skipped.length
      ? `${label}没有可用规则：${skipped.map((item) => `${item.name}（${item.reason}）`).join('、')}`
      : `${label}中没有启用中的规则`;
    throw new HttpError(502, reason, { skipped });
  }

  ensureUniqueRuleIds(merged);
  return {
    content: stringifyLegadoRules(merged),
    contentType: LEGADO_RULE_CONTENT_TYPE,
    lastModified,
    stats: {
      resources: included.length,
      rules: merged.length,
      duplicates,
      skipped: skipped.length,
      ruleType,
    },
    included,
    skipped,
  };
}
