import { db } from './db.js';
import { HttpError } from './errors.js';
import { normalizeRuleType } from './legado-rules.js';
import {
  aggregateSlugPrefix,
  allocateSlug,
  isReservedSlug,
  isValidSlug,
  resourceSlugPrefix,
} from './shared/slug.js';

/*
 * 资源/聚合/家庭状态页共用的 slug 生成与输入校验。
 * 统一内核是 shared/slug.js；这里只提供数据库上下文（命名空间占用、下一 id）
 * 和“显式提交 / 未提交”策略，避免各入口各写一套。
 */

const SLUG_ERROR_MESSAGE = '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符';

/** 聚合表的下一个自增 id（SQLite 无 AUTOINCREMENT 时等同于 MAX(id)+1）。 */
export function nextAggregateId() {
  const row = db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS next FROM aggregates').get();
  return Number(row.next);
}

/** 资源表的下一个自增 id。 */
export function nextResourceId() {
  const row = db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS next FROM resources').get();
  return Number(row.next);
}

/** 资源/聚合共享命名空间：任一表已占用即冲突；可排除对象自身。 */
export function resourceSlugTaken(slug, { resourceId = null, aggregateId = null } = {}) {
  const resource = db
    .prepare('SELECT id FROM resources WHERE slug = ? AND id <> ?')
    .get(slug, resourceId === null ? -1 : Number(resourceId));
  if (resource) return true;
  const aggregate = db
    .prepare('SELECT id FROM aggregates WHERE slug = ? AND id <> ?')
    .get(slug, aggregateId === null ? -1 : Number(aggregateId));
  return Boolean(aggregate);
}

export function allocateResourceSlug({ name, kind, ruleType = '', id = null, exists = null }) {
  const targetId = id === null || id === undefined ? nextResourceId() : id;
  const taken = (candidate) => {
    if (typeof exists === 'function' && exists(candidate)) return true;
    return resourceSlugTaken(candidate, { resourceId: targetId });
  };
  return allocateSlug({
    name,
    prefix: resourceSlugPrefix(kind, ruleType),
    id: targetId,
    exists: taken,
  });
}

export function allocateAggregateSlug({ name, kind, ruleType = '', id = null, exists = null }) {
  const targetId = id === null || id === undefined ? nextAggregateId() : id;
  const taken = (candidate) => {
    if (typeof exists === 'function' && exists(candidate)) return true;
    const own = db
      .prepare('SELECT id FROM aggregates WHERE slug = ? AND id <> ?')
      .get(candidate, targetId);
    if (own) return true;
    return Boolean(db.prepare('SELECT id FROM resources WHERE slug = ?').get(candidate));
  };
  return allocateSlug({
    name,
    prefix: aggregateSlugPrefix(kind, ruleType),
    id: targetId,
    exists: taken,
  });
}

function allocateOrConflict(allocate, args) {
  try {
    return allocate(args);
  } catch (err) {
    if (err?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, '公开链接冲突过多，请修改名称后重试', {
        code: 'SLUG_COLLISION_EXHAUSTED',
      });
    }
    throw err;
  }
}

function submittedSlug(input, errors) {
  if (input.slug === undefined || input.slug === null) return '';
  const submitted = String(input.slug).trim();
  if (submitted && (!isValidSlug(submitted) || isReservedSlug(submitted))) {
    errors.push(SLUG_ERROR_MESSAGE);
  }
  return submitted;
}

/** 显式提交必须合法且非保留字；未提交时更新沿用 existing.slug，新建按名称生成。 */
export function resolveResourceSlugInput(
  input,
  existing,
  name,
  kind,
  ruleType,
  errors,
  knownKinds,
) {
  const submitted = submittedSlug(input, errors);
  if (submitted) return submitted;
  let slug = existing?.slug ?? '';
  if (!existing && knownKinds.includes(kind)) {
    slug = allocateOrConflict(allocateResourceSlug, { name, kind, ruleType });
  }
  if (!slug) errors.push(SLUG_ERROR_MESSAGE);
  return slug;
}

/** 聚合规则子类型取自 config.ruleType；其余逻辑与资源一致。 */
export function resolveAggregateSlugInput(input, existing, name, kind, errors, knownKinds) {
  const submitted = submittedSlug(input, errors);
  if (submitted) return submitted;
  let slug = existing?.slug ?? '';
  if (!existing && knownKinds.includes(kind)) {
    const ruleType = kind === 'rules' ? normalizeRuleType(input.config?.ruleType) : '';
    slug = allocateOrConflict(allocateAggregateSlug, { name, kind, ruleType });
  }
  if (!slug) errors.push(SLUG_ERROR_MESSAGE);
  return slug;
}
