import { randomInt } from 'node:crypto';

/*
 * 统一 slug 生成与校验（唯一实现）。
 *
 * slug 直接出现在公开链接里（/sub/<slug>、/tvbox/<slug>.json 等），
 * 所以任何生成结果都必须满足 isValidSlug，并且要避开路由保留字。
 * isValidSlug 只校验语法；保留字仅约束生成结果、allocateSlug 与 ensureUnique。
 * 冲突消解由调用方按命名空间传入 exists，本模块不持有跨请求的 used 集合。
 *
 * 两条生成路径：
 * - buildSlug / ensureUnique / planSlugAssignments 保持确定性（MCP、TVBox
 *   渲染期 key、迁移计划依赖相同输入得到相同结果）。
 * - 只有 allocateSlug 为新对象生成随机 slug：`<prefix>-<8 位小写 base36>`，
 *   默认随机源是 node:crypto 的 randomInt，不使用 Math.random 或时间戳。
 *
 * 长度规则：基础部分默认 ≤48，冲突后缀后 ≤56；TVBox 渲染显式传 maxLength=24。
 */

const BASE_MAX_LENGTH = 48;
const FINAL_MAX_LENGTH = 56;
const MIN_MAX_LENGTH = 3;
// 冲突后缀范围为 -2 … -999；搜索必须有上限：宁可抛确定性错误，
// 也不无限循环或返回重复 slug。上限与 01/03 文档、迁移报告保持一致。
const COLLISION_SUFFIX_MAX = 999;

const RANDOM_SUFFIX_LENGTH = 8;
const RANDOM_SUFFIX_SPACE = 36 ** RANDOM_SUFFIX_LENGTH;
const RANDOM_SUFFIX_SHAPE = /^[a-z0-9]{8}$/;
const DEFAULT_ALLOCATE_ATTEMPTS = 8;

const COMBINING_MARKS = /[̀-ͯ]/g;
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

/** 公开对象前缀，顺序固定（16 → 17：新增文件聚合 `file`）。 */
export const SLUG_PREFIXES = Object.freeze([
  'rules',
  'rules-replace',
  'rules-toc',
  'tvbox',
  'booksrc',
  'opml',
  'raw',
  'ai',
  'sub',
  'tvbox-agg',
  'booksrc-agg',
  'profile',
  'cc',
  'mcp',
  'mcp-agg',
  'status',
  'file',
]);

const DEFAULT_RESERVED_SLUGS = new Set(RESERVED_SLUGS);

/**
 * 去掉首尾连字符。
 * @param {string} value
 * @returns {string}
 */
function trimEdgeHyphens(value) {
  return value.replace(EDGE_HYPHENS, '');
}

/**
 * 校验并返回 maxLength（3–56 的整数）。
 * @param {number} maxLength
 * @param {string} label
 * @returns {number}
 */
function resolveMaxLength(maxLength, label) {
  if (!Number.isInteger(maxLength) || maxLength < MIN_MAX_LENGTH || maxLength > FINAL_MAX_LENGTH) {
    throw new TypeError(`${label} 的 maxLength 必须是 3 到 56 的整数`);
  }
  return maxLength;
}

/**
 * 校验前缀形状并返回。
 * @param {unknown} prefix
 * @returns {string}
 */
function assertPrefix(prefix) {
  // 前缀只校验形状（小写字母/数字，可用单连字符分段）；SLUG_PREFIXES
  // 是各对象的映射表，不是 buildSlug 的封闭枚举，测试/内部调用允许自定义前缀。
  if (typeof prefix !== 'string' || !PREFIX_SHAPE.test(prefix)) {
    throw new TypeError('prefix 必须是合法的小写 slug 前缀');
  }
  return prefix;
}

/**
 * 校验正整数 id 并返回。
 * @param {number} id
 * @param {string} label
 * @returns {number}
 */
function assertPositiveId(id, label) {
  if (!Number.isInteger(id) || id <= 0) {
    throw new TypeError(`${label} 的 id 必须是正整数`);
  }
  return id;
}

/**
 * 把任意名称转成 slug 片段；无法表示的字符（中文、符号）会被丢弃。
 * maxLength 默认为基础长度 48，调用方最长只能显式放宽到 56。
 * @param {unknown} name
 * @param {number} [maxLength]
 * @returns {string}
 */
export function slugifyName(name, maxLength = BASE_MAX_LENGTH) {
  const limit = resolveMaxLength(maxLength, 'slugifyName');
  if (name === null || name === undefined || name === '') return '';
  const normalized = String(name)
    .normalize('NFKD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace(NON_SLUG_RUN, '-');
  const trimmed = trimEdgeHyphens(normalized);
  const bounded = trimmed.slice(0, limit);
  // 截断可能正好落在连字符上，尾部连字符会让 slug 非法。
  return bounded.replace(TRAILING_HYPHENS, '');
}

/**
 * 是否为全局路由保留字（与 isValidSlug 的语法校验相互独立）。
 * @param {unknown} slug
 * @returns {boolean}
 */
export function isReservedSlug(slug) {
  return typeof slug === 'string' && DEFAULT_RESERVED_SLUGS.has(slug);
}

/**
 * 校验 slug 的语法是否合法（产品 AC-P1-02）。
 *
 * 规则只看语法：字符串、1–maxLength 字符、仅小写 a-z0-9-、首尾字母数字。
 * 保留字（api/subdeck/tvbox 等）本身语法合法，因此返回 true；
 * 保留字只影响 buildSlug 的生成结果与 ensureUnique/allocateSlug 的入参校验，
 * 不得把“是否保留字”混进合法性定义。
 * @param {unknown} slug
 * @param {number} [maxLength]
 * @returns {boolean}
 */
export function isValidSlug(slug, maxLength = FINAL_MAX_LENGTH) {
  const limit = resolveMaxLength(maxLength, 'isValidSlug');
  return (
    typeof slug === 'string' && slug.length > 0 && slug.length <= limit && SLUG_SHAPE.test(slug)
  );
}

/**
 * 生成对象的 slug：名称可用就直接用，否则回退到 `<prefix>-<id>`。
 *
 * 基础名按 min(48, maxLength) 截断；回退结果必须不超过 maxLength。
 * SEC-P1-08：options.reserved 只用于追加业务自定义保留字，默认保留字
 * 始终生效（两者取并集）；即使传 reserved: [] 或空 Set，也无法放行
 * RESERVED_SLUGS，例如 { name: 'api', prefix: 'x', id: 1, reserved: [] }
 * 必然回退为 'x-1'。
 * @param {{
 *   name?: unknown,
 *   prefix?: string,
 *   id?: number,
 *   maxLength?: number,
 *   reserved?: readonly string[] | Set<string>,
 * }} options
 * @returns {string}
 */
export function buildSlug(options) {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('buildSlug 需要 options 对象');
  }
  const maxLength = resolveMaxLength(options.maxLength ?? FINAL_MAX_LENGTH, 'buildSlug');
  // reserved 先校验：即使名称本身可用，非法参数也必须显式失败。
  const reserved = toReservedSet(options.reserved);
  const base = slugifyName(options.name, Math.min(BASE_MAX_LENGTH, maxLength));
  if (base !== '' && !reserved.has(base)) return base;

  const { id } = options;
  const prefix = assertPrefix(options.prefix);
  assertPositiveId(id, 'buildSlug 回退');
  const fallback = `${prefix}-${id}`;
  if (fallback.length > maxLength || !isValidSlug(fallback, maxLength)) {
    throw new TypeError(`buildSlug 回退结果必须是不超过 ${maxLength} 字符的合法 slug`);
  }
  return fallback;
}

/**
 * 在调用方给定的命名空间里找第一个未被占用的 slug。
 *
 * 契约：调用方必须先经 buildSlug 生成 base；base 必须是语法合法、≤maxLength
 * 且非保留字的 slug。保留字检查独立于 isValidSlug（后者只看语法）。
 * 冲突后缀为 -2 … -999；搜索耗尽抛 SLUG_COLLISION_EXHAUSTED。
 * @param {string} base
 * @param {(candidate: string) => boolean} exists
 * @param {{ maxLength?: number }} [options]
 * @returns {string}
 */
export function ensureUnique(base, exists, options = {}) {
  if (options === null || typeof options !== 'object') {
    throw new TypeError('ensureUnique 的 options 必须是对象');
  }
  const maxLength = resolveMaxLength(options.maxLength ?? FINAL_MAX_LENGTH, 'ensureUnique');
  if (
    typeof base !== 'string' ||
    base.length === 0 ||
    base.length > maxLength ||
    !isValidSlug(base, maxLength) ||
    isReservedSlug(base)
  ) {
    throw new TypeError(
      `ensureUnique 的 base 必须是合法且非保留字、不超过 ${maxLength} 字符的 slug`,
    );
  }
  if (typeof exists !== 'function') {
    throw new TypeError('ensureUnique 的 exists 必须是函数');
  }
  if (!exists(base)) return base;

  for (let suffix = 2; suffix <= COLLISION_SUFFIX_MAX; suffix += 1) {
    const candidate = buildUniqueCandidate(base, suffix, maxLength);
    if (candidate !== null && !exists(candidate)) return candidate;
  }
  const error = new Error(`slug 冲突搜索耗尽：${base}`);
  /** @type {{ code?: string }} */ (error).code = 'SLUG_COLLISION_EXHAUSTED';
  throw error;
}

/** 默认随机源：8 位小写 base36（36^8 < 2^48，randomInt 可均匀覆盖）。 */
function defaultRandomSuffix() {
  return randomInt(RANDOM_SUFFIX_SPACE).toString(36).padStart(RANDOM_SUFFIX_LENGTH, '0');
}

/**
 * 为新对象随机分配 slug：`<prefix>-<8 位小写 base36>`。
 *
 * 只用于“客户端未显式提交 slug”的创建入口；buildSlug/ensureUnique 的
 * 确定性语义不受影响。候选必须语法合法、非保留字且 exists 返回 false；
 * 冲突时重新生成，最多 attempts 次（默认 8），耗尽抛
 * SLUG_COLLISION_EXHAUSTED，不再追加 -2…-999。
 * randomSuffix 可注入，测试用它得到确定候选。
 * @param {{
 *   prefix?: string,
 *   exists?: (candidate: string) => boolean,
 *   maxLength?: number,
 *   randomSuffix?: () => string,
 *   attempts?: number,
 * }} [options]
 * @returns {string}
 */
export function allocateSlug({
  prefix,
  exists,
  maxLength = FINAL_MAX_LENGTH,
  randomSuffix = defaultRandomSuffix,
  attempts = DEFAULT_ALLOCATE_ATTEMPTS,
} = {}) {
  const limit = resolveMaxLength(maxLength, 'allocateSlug');
  assertPrefix(prefix);
  if (typeof exists !== 'function') {
    throw new TypeError('allocateSlug 的 exists 必须是函数');
  }
  if (typeof randomSuffix !== 'function') {
    throw new TypeError('allocateSlug 的 randomSuffix 必须是函数');
  }
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new TypeError('allocateSlug 的 attempts 必须是正整数');
  }
  // 前缀 + 连字符 + 8 位后缀必须能放进 maxLength，否则重试也不会成功。
  const minimumLength = prefix.length + 1 + RANDOM_SUFFIX_LENGTH;
  if (minimumLength > limit) {
    throw new TypeError(`allocateSlug 的 prefix 需要至少 ${minimumLength} 字符的 maxLength`);
  }

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const suffix = randomSuffix();
    if (typeof suffix !== 'string' || !RANDOM_SUFFIX_SHAPE.test(suffix)) {
      throw new TypeError('allocateSlug 的 randomSuffix 必须返回 8 位小写 base36 字符串');
    }
    const candidate = `${prefix}-${suffix}`;
    if (!isValidSlug(candidate, limit) || isReservedSlug(candidate)) {
      throw new TypeError(`allocateSlug 生成了非法 slug：${candidate}`);
    }
    if (!exists(candidate)) return candidate;
  }

  const error = new Error(`slug 随机分配冲突耗尽：${prefix}（已尝试 ${attempts} 次）`);
  /** @type {{ code?: string }} */ (error).code = 'SLUG_COLLISION_EXHAUSTED';
  throw error;
}

/**
 * 资源类型 → 公开链接前缀（计划 §7.2）。未知 kind 抛 TypeError。
 * @param {string} kind
 * @param {string} [ruleType]
 * @returns {string}
 */
export function resourceSlugPrefix(kind, ruleType) {
  switch (kind) {
    case 'rules':
      if (ruleType === 'replace') return 'rules-replace';
      if (ruleType === 'toc') return 'rules-toc';
      return 'rules';
    case 'tvbox_json':
      return 'tvbox';
    case 'legado_book_source':
      return 'booksrc';
    case 'opml':
      return 'opml';
    case 'raw':
      return 'raw';
    case 'ai_model':
      return 'ai';
    default:
      throw new TypeError(`未知的资源类型：${String(kind)}`);
  }
}

/**
 * 聚合类型 → 公开链接前缀（计划 §7.2）。未知 kind 抛 TypeError。
 * @param {string} kind
 * @param {string} [ruleType]
 * @returns {string}
 */
export function aggregateSlugPrefix(kind, ruleType) {
  switch (kind) {
    case 'substore':
      return 'sub';
    case 'rules':
      return resourceSlugPrefix('rules', ruleType);
    case 'tvbox':
      return 'tvbox-agg';
    case 'book_source':
      return 'booksrc-agg';
    case 'profile':
      return 'profile';
    case 'ai':
      return 'cc';
    case 'file':
      return 'file';
    default:
      throw new TypeError(`未知的聚合类型：${String(kind)}`);
  }
}

/**
 * 迁移计划中的一行（只读取 id/name/oldSlug）。
 * @typedef {object} SlugPlanRow
 * @property {number} id
 * @property {unknown} [name]
 * @property {string} [oldSlug]
 */

/**
 * 迁移用的纯函数：给定行集（id 升序）与命名空间 used 集合，计算目标 slug。
 *
 * - 不读写 DB、不使用 Date/Math.random；相同输入必然得到相同输出。
 * - rows 在函数内仍会按 id 升序稳定排序；prefix 可为字符串或 (row) => string。
 * - 每行 buildSlug + ensureUnique，结果写入 used 后继续处理下一行。
 * - reason：name（名称直接可用）/ fallback（名称不可用回退）/ conflict（冲突加后缀）。
 * @param {{
 *   rows?: SlugPlanRow[],
 *   prefix?: string | ((row: SlugPlanRow) => string),
 *   maxLength?: number,
 *   used?: Set<string>,
 * }} [options]
 * @returns {{
 *   entries: Array<{ id: number, oldSlug: string, newSlug: string, action: string, reason: string }>,
 *   used: Set<string>,
 * }}
 */
export function planSlugAssignments({
  rows,
  prefix,
  maxLength = FINAL_MAX_LENGTH,
  used = new Set(),
} = {}) {
  const limit = resolveMaxLength(maxLength, 'planSlugAssignments');
  if (!Array.isArray(rows)) throw new TypeError('planSlugAssignments 的 rows 必须是数组');
  if (!(used instanceof Set)) throw new TypeError('planSlugAssignments 的 used 必须是 Set');
  /** @type {(row: SlugPlanRow) => string} */
  let prefixFor;
  if (typeof prefix === 'function') {
    prefixFor = prefix;
  } else if (typeof prefix === 'string') {
    assertPrefix(prefix);
    prefixFor = () => prefix;
  } else {
    throw new TypeError('planSlugAssignments 的 prefix 必须是字符串或函数');
  }

  const sorted = [...rows].sort((left, right) => left.id - right.id);
  const entries = [];
  for (const row of sorted) {
    if (row === null || typeof row !== 'object') {
      throw new TypeError('planSlugAssignments 的 row 必须是对象');
    }
    const id = assertPositiveId(row.id, 'planSlugAssignments 的 row');
    const rowPrefix = prefixFor(row);
    assertPrefix(rowPrefix);
    const nameBase = slugifyName(row.name, Math.min(BASE_MAX_LENGTH, limit));
    const base = buildSlug({ name: row.name, prefix: rowPrefix, id, maxLength: limit });
    const newSlug = ensureUnique(base, (candidate) => used.has(candidate), {
      maxLength: limit,
    });
    used.add(newSlug);
    const oldSlug = typeof row.oldSlug === 'string' ? row.oldSlug : '';
    const reason =
      newSlug !== base
        ? 'conflict'
        : nameBase !== '' && !isReservedSlug(nameBase)
          ? 'name'
          : 'fallback';
    entries.push({
      id,
      oldSlug,
      newSlug,
      action: oldSlug === newSlug ? 'keep' : 'update',
      reason,
    });
  }
  return { entries, used };
}

/**
 * 合并默认保留字与调用方自定义保留字；传 [] 或空 Set 只表示“没有额外保留字”。
 * @param {readonly string[] | Set<string>} [reserved]
 * @returns {Set<string>}
 */
function toReservedSet(reserved) {
  // SEC-P1-08：自定义 reserved 与默认保留字取并集；传 [] 或空 Set
  // 只是“没有额外保留字”，不能关闭默认保留字。
  if (reserved === undefined) return DEFAULT_RESERVED_SLUGS;
  if (Array.isArray(reserved)) return new Set([...DEFAULT_RESERVED_SLUGS, ...reserved]);
  if (reserved instanceof Set) return new Set([...DEFAULT_RESERVED_SLUGS, ...reserved]);
  throw new TypeError('buildSlug 的 reserved 必须是数组或 Set');
}

/**
 * 冲突候选：base 截断后追加 -N；拼不出合法 slug 时返回 null。
 * @param {string} base
 * @param {number} sequence
 * @param {number} maxLength
 * @returns {string | null}
 */
function buildUniqueCandidate(base, sequence, maxLength) {
  const suffix = `-${sequence}`;
  const stemLength = maxLength - suffix.length;
  // 后缀已占满长度时拼不出合法 slug，直接跳过，绝不返回非法值。
  if (stemLength < 1) return null;
  const stem = base.slice(0, stemLength).replace(TRAILING_HYPHENS, '');
  const candidate = `${stem}${suffix}`;
  if (!isValidSlug(candidate, maxLength) || candidate.length > maxLength) return null;
  return candidate;
}
