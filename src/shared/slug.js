/*
 * 统一 slug 生成与校验。
 *
 * slug 直接出现在公开链接里（/sub/<slug>、/tvbox/<slug>.json 等），
 * 所以任何生成结果都必须满足 isValidSlug，并且要避开路由保留字。
 * isValidSlug 只校验语法；保留字仅约束生成结果（buildSlug）与 ensureUnique 入参。
 * 冲突消解由调用方按命名空间传入 exists，本模块不持有跨请求的 used 集合。
 */

const BASE_MAX_LENGTH = 48;
const FINAL_MAX_LENGTH = 56;
const MIN_MAX_LENGTH = 3;
// 冲突搜索必须有上限：宁可抛确定性错误，也不无限循环或返回重复 slug。
const COLLISION_SEARCH_LIMIT = 999;

const COMBINING_MARKS = /[\u0300-\u036f]/g;
const NON_SLUG_RUN = /[^a-z0-9]+/g;
const EDGE_HYPHENS = /^-+|-+$/g;
const TRAILING_HYPHENS = /-+$/;
// 校验允许连续 '-'（历史数据可能产生），但生成逻辑不会产出连续 '-'。
const SLUG_SHAPE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const PREFIX_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const RESERVED_SLUGS = Object.freeze([
  'subdeck',
  'api',
  'deck',
  'mcp',
  'sub',
  'rules',
  'tvbox',
  'booksource',
  'profile',
  'cc',
  'raw',
  'opml',
  'assets',
  'favicon.ico',
]);

const DEFAULT_RESERVED_SLUGS = new Set(RESERVED_SLUGS);

function trimEdgeHyphens(value) {
  return value.replace(EDGE_HYPHENS, '');
}

/**
 * 把任意名称转成 slug 片段；无法表示的字符（中文、符号）会被丢弃。
 */
export function slugifyName(name) {
  if (name === null || name === undefined || name === '') return '';
  const normalized = String(name)
    .normalize('NFKD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace(NON_SLUG_RUN, '-');
  const trimmed = trimEdgeHyphens(normalized);
  const bounded = trimmed.slice(0, BASE_MAX_LENGTH);
  // 截断可能正好落在连字符上，尾部连字符会让 slug 非法。
  return bounded.replace(TRAILING_HYPHENS, '');
}

/**
 * 校验 slug 的语法是否合法（产品 AC-P1-02）。
 *
 * 规则只看语法：字符串、1–56 字符、仅小写 a-z0-9-、首尾字母数字。
 * 保留字（api/subdeck/tvbox 等）本身语法合法，因此返回 true；
 * 保留字只影响 buildSlug 的生成结果与 ensureUnique 的入参校验，
 * 不得把“是否保留字”混进合法性定义。
 */
export function isValidSlug(slug) {
  return (
    typeof slug === 'string' &&
    slug.length > 0 &&
    slug.length <= FINAL_MAX_LENGTH &&
    SLUG_SHAPE.test(slug)
  );
}

/**
 * 生成对象的 slug：名称可用就直接用，否则回退到 `<prefix>-<id>`。
 *
 * SEC-P1-08：options.reserved 只用于追加业务自定义保留字，默认保留字
 * 始终生效（两者取并集）；即使传 reserved: [] 或空 Set，也无法放行
 * RESERVED_SLUGS，例如 { name: 'api', prefix: 'x', id: 1, reserved: [] }
 * 必然回退为 'x-1'。
 */
export function buildSlug(options) {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('buildSlug 需要 options 对象');
  }
  // reserved 先校验：即使名称本身可用，非法参数也必须显式失败。
  const reserved = toReservedSet(options.reserved);
  const base = slugifyName(options.name);
  if (base !== '' && !reserved.has(base)) return base;

  const { prefix, id } = options;
  if (typeof prefix !== 'string' || !PREFIX_SHAPE.test(prefix)) {
    throw new TypeError('buildSlug 回退时 prefix 必须是合法前缀');
  }
  if (!Number.isInteger(id) || id <= 0) {
    throw new TypeError('buildSlug 回退时 id 必须是正整数');
  }
  const fallback = `${prefix}-${id}`;
  if (fallback.length > BASE_MAX_LENGTH || !isValidSlug(fallback)) {
    throw new TypeError('buildSlug 回退结果必须是不超过 48 字符的合法 slug');
  }
  return fallback;
}

/**
 * 在调用方给定的命名空间里找第一个未被占用的 slug。
 *
 * 契约：调用方必须先经 buildSlug 生成 base；base 必须是语法合法、≤48 字符
 * 且非保留字的 slug。保留字检查独立于 isValidSlug（后者只看语法）：
 * 命中默认 RESERVED_SLUGS 的 base（如 'api'、'subdeck'）直接抛 TypeError，
 * 这里不做静默改名，也绝不会返回保留字。
 */
export function ensureUnique(base, exists, options = {}) {
  if (
    typeof base !== 'string' ||
    !isValidSlug(base) ||
    base.length > BASE_MAX_LENGTH ||
    DEFAULT_RESERVED_SLUGS.has(base)
  ) {
    throw new TypeError('ensureUnique 的 base 必须是合法且非保留字、不超过 48 字符的 slug');
  }
  if (typeof exists !== 'function') {
    throw new TypeError('ensureUnique 的 exists 必须是函数');
  }
  const maxLength = resolveMaxLength(options);
  if (!exists(base)) return base;

  for (let attempt = 0; attempt < COLLISION_SEARCH_LIMIT; attempt += 1) {
    const candidate = buildUniqueCandidate(base, attempt + 2, maxLength);
    if (candidate !== null && !exists(candidate)) return candidate;
  }
  const error = new Error(`slug 冲突搜索耗尽：${base}`);
  error.code = 'SLUG_COLLISION_EXHAUSTED';
  throw error;
}

function toReservedSet(reserved) {
  // SEC-P1-08：自定义 reserved 与默认保留字取并集；传 [] 或空 Set
  // 只是“没有额外保留字”，不能关闭默认保留字。
  if (reserved === undefined) return DEFAULT_RESERVED_SLUGS;
  if (Array.isArray(reserved)) return new Set([...DEFAULT_RESERVED_SLUGS, ...reserved]);
  if (reserved instanceof Set) return new Set([...DEFAULT_RESERVED_SLUGS, ...reserved]);
  throw new TypeError('buildSlug 的 reserved 必须是数组或 Set');
}

function resolveMaxLength(options) {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('ensureUnique 的 options 必须是对象');
  }
  const { maxLength = FINAL_MAX_LENGTH } = options;
  if (!Number.isInteger(maxLength) || maxLength < MIN_MAX_LENGTH || maxLength > FINAL_MAX_LENGTH) {
    throw new TypeError('ensureUnique 的 maxLength 必须是 3 到 56 的整数');
  }
  return maxLength;
}

function buildUniqueCandidate(base, sequence, maxLength) {
  const suffix = `-${sequence}`;
  const stemLength = maxLength - suffix.length;
  // 后缀已占满长度时拼不出合法 slug，直接跳过，绝不返回非法值。
  if (stemLength < 1) return null;
  const stem = base.slice(0, stemLength).replace(TRAILING_HYPHENS, '');
  const candidate = `${stem}${suffix}`;
  if (!isValidSlug(candidate) || candidate.length > maxLength) return null;
  return candidate;
}
