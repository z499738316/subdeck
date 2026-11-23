import { db } from '../../db.js';
import { HttpError } from '../../errors.js';
import { normalizeRuleType } from '../../legado-rules.js';
import {
  aggregateSlugPrefix,
  allocateSlug,
  isReservedSlug,
  isValidSlug,
  resourceSlugPrefix,
} from '../../shared/slug.js';

/*
 * 资源/聚合/家庭状态页共用的 slug 生成与输入校验。
 * 统一内核是 shared/slug.js；这里只提供数据库上下文（命名空间占用）
 * 和“显式提交 / 未提交”策略，避免各入口各写一套。
 *
 * 新建对象未提交 slug 时统一随机生成 `<prefix>-<8 位小写 base36>`；
 * 显式提交的 slug 原样保留，语法非法 400、命名空间冲突 409。
 */

export const SLUG_ERROR_MESSAGE = '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符';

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

/** 把调用方额外的占用判断与资源/聚合共享命名空间合并。 */
function withNamespaceExists(exists) {
  const extraExists = typeof exists === 'function' ? exists : null;
  return (candidate) =>
    (extraExists ? extraExists(candidate) : false) || resourceSlugTaken(candidate);
}

/** 随机分配耗尽时统一转成 409，避免把内部冲突暴露成 500。 */
export function allocateSlugOrConflict(options) {
  try {
    return allocateSlug(options);
  } catch (err) {
    if (err?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, '公开链接生成冲突过多，请稍后重试', {
        code: 'SLUG_COLLISION_EXHAUSTED',
      });
    }
    throw err;
  }
}

/**
 * 新建资源随机 slug；kind/ruleType 决定前缀。
 * exists 用于同轮尚未落库的提案去重（例如 AI 工具一次生成多个创建提案），
 * 最终候选仍会与资源/聚合两张表查重。
 */
export function allocateResourceSlug({
  kind,
  ruleType = '',
  exists = null,
  randomSuffix,
  attempts,
} = {}) {
  return allocateSlugOrConflict({
    prefix: resourceSlugPrefix(kind, ruleType),
    exists: withNamespaceExists(exists),
    randomSuffix,
    attempts,
  });
}

/** 新建聚合随机 slug；资源/聚合共享同一公开命名空间。 */
export function allocateAggregateSlug({
  kind,
  ruleType = '',
  exists = null,
  randomSuffix,
  attempts,
} = {}) {
  return allocateSlugOrConflict({
    prefix: aggregateSlugPrefix(kind, ruleType),
    exists: withNamespaceExists(exists),
    randomSuffix,
    attempts,
  });
}

function submittedSlug(input, errors) {
  if (input.slug === undefined || input.slug === null) return '';
  const submitted = String(input.slug).trim();
  if (submitted && (!isValidSlug(submitted) || isReservedSlug(submitted))) {
    errors.push(SLUG_ERROR_MESSAGE);
  }
  return submitted;
}

/** 显式提交必须合法且非保留字；未提交时更新沿用 existing.slug，新建随机生成。 */
export function resolveResourceSlugInput(input, existing, kind, ruleType, errors, knownKinds) {
  const submitted = submittedSlug(input, errors);
  if (submitted) return submitted;
  let slug = existing?.slug ?? '';
  if (!existing && knownKinds.includes(kind)) {
    slug = allocateResourceSlug({ kind, ruleType });
  }
  if (!slug) errors.push(SLUG_ERROR_MESSAGE);
  return slug;
}

/** 聚合规则子类型取自 config.ruleType；其余逻辑与资源一致。 */
export function resolveAggregateSlugInput(input, existing, kind, errors, knownKinds) {
  const submitted = submittedSlug(input, errors);
  if (submitted) return submitted;
  let slug = existing?.slug ?? '';
  if (!existing && knownKinds.includes(kind)) {
    const ruleType = kind === 'rules' ? normalizeRuleType(input.config?.ruleType) : '';
    slug = allocateAggregateSlug({ kind, ruleType });
  }
  if (!slug) errors.push(SLUG_ERROR_MESSAGE);
  return slug;
}

/**
 * AI 提案/AI 助手等非表单入口的显式 slug 校验：合法且未被占用才原样返回。
 * 语法非法或保留字抛 400，命名空间冲突抛 409；空值返回 '' 由调用方随机分配。
 */
export function assertSubmittedResourceSlug(value, { exists = null } = {}) {
  const submitted = String(value ?? '').trim();
  if (!submitted) return '';
  if (!isValidSlug(submitted) || isReservedSlug(submitted)) {
    throw new HttpError(400, SLUG_ERROR_MESSAGE, { errors: [SLUG_ERROR_MESSAGE] });
  }
  if (typeof exists === 'function' && exists(submitted)) {
    throw new HttpError(409, '该公开链接已被使用', { errors: ['公开链接已被使用'] });
  }
  if (db.prepare('SELECT id FROM resources WHERE slug = ?').get(submitted)) {
    throw new HttpError(409, '该公开链接已被使用', { errors: ['公开链接已被使用'] });
  }
  if (db.prepare('SELECT id FROM aggregates WHERE slug = ?').get(submitted)) {
    throw new HttpError(409, '该公开链接已被同名聚合使用', { errors: ['公开链接已被使用'] });
  }
  return submitted;
}
