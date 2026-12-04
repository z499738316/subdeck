/*
 * B3b resources 行级数据访问（注入 3.0 baseline 连接）。
 * 显式列白名单：不读取/写入 legacy 列（resources.ai_key / access_token）。
 * 所有写入使用参数绑定；单资源写入由调用方提供 revision 条件（CAS）。
 */
import {
  allocateSlug,
  isReservedSlug,
  isValidSlug,
  resourceSlugPrefix,
} from '../../../shared/slug.js';
import { HttpError } from '../../../infra/errors.js';
import { budgetPeriodRange } from '../../../shared/ai/budget-config.js';

export const RESOURCE_COLUMNS = Object.freeze([
  'id',
  'slug',
  'name',
  'kind',
  'behavior',
  'format',
  'interval',
  'description',
  'content',
  'enabled',
  'revision',
  'created_at',
  'updated_at',
  'source_url',
  'source_auto_update',
  'source_interval',
  'source_synced_at',
  'source_checked_at',
  'source_error',
  'rule_type',
  'ai_protocol',
  'ai_endpoints',
  'ai_base_url',
  'ai_model',
  'ai_models',
  'ai_model_type',
  'ai_capabilities',
  'ai_type_config',
  'ai_limits',
  'ai_auth',
  'ai_allow_private',
  'ai_thinking_policy',
  'ai_price_input',
  'ai_price_output',
  'ai_price_cache_write',
  'ai_price_cache_read',
  'ai_price_request',
  'ai_multiplier',
  'ai_pricing_configured',
  'ai_billing_mode',
  'ai_billing_expression',
  'ai_billing_unit',
  'ai_billing_unit_size',
  'ai_billing_unit_price',
  'ai_budget',
  'ai_key_strategy',
  'tvbox_epg_template',
  'tvbox_logo_template',
  'merged_into',
]);

const SELECT_LIST = RESOURCE_COLUMNS.join(', ');

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function findResourceRow(db, id) {
  return db.prepare(`SELECT ${SELECT_LIST} FROM resources WHERE id = ?`).get(Number(id)) || null;
}

export function listResourceRows(db, { kind = '', q = '', limit = 50, offset = 0 } = {}) {
  const where = ['merged_into IS NULL'];
  const params = [];
  if (kind) {
    where.push('kind = ?');
    params.push(String(kind));
  }
  if (q) {
    const like = `%${escapeLike(q)}%`;
    where.push("(name LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }
  return db
    .prepare(
      `SELECT ${SELECT_LIST} FROM resources WHERE ${where.join(' AND ')}
       ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, Number(limit), Number(offset));
}

export function countResourceRows(db, { kind = '', q = '' } = {}) {
  const where = ['merged_into IS NULL'];
  const params = [];
  if (kind) {
    where.push('kind = ?');
    params.push(String(kind));
  }
  if (q) {
    const like = `%${escapeLike(q)}%`;
    where.push("(name LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }
  return Number(
    db.prepare(`SELECT COUNT(*) AS n FROM resources WHERE ${where.join(' AND ')}`).get(...params).n,
  );
}

/** 资源/聚合共享公开命名空间。 */
export function resourceSlugTaken(db, slug, { resourceId = null, aggregateId = null } = {}) {
  const resource = db
    .prepare('SELECT id FROM resources WHERE slug = ? AND id <> ?')
    .get(String(slug), resourceId === null ? -1 : Number(resourceId));
  if (resource) return true;
  const aggregate = db
    .prepare('SELECT id FROM aggregates WHERE slug = ? AND id <> ?')
    .get(String(slug), aggregateId === null ? -1 : Number(aggregateId));
  return Boolean(aggregate);
}

export function assertSlugAvailable(db, slug, options = {}) {
  if (resourceSlugTaken(db, slug, options)) {
    throw new HttpError(409, '该公开链接已被使用', {
      code: 'conflict',
      fieldErrors: [{ path: 'body.slug', message: '公开链接已被使用' }],
    });
  }
}

/** 未提交 slug 时随机生成 `prefix-8位base36`；冲突耗尽 409。 */
export function allocateResourceSlugV3(db, { kind, ruleType = '', exists = null } = {}) {
  const taken = (candidate) =>
    (typeof exists === 'function' ? exists(candidate) : false) || resourceSlugTaken(db, candidate);
  try {
    return allocateSlug({ prefix: resourceSlugPrefix(kind, ruleType), exists: taken });
  } catch (err) {
    if (err?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, '公开链接生成冲突过多，请稍后重试', {
        code: 'conflict',
      });
    }
    throw err;
  }
}

/** 校验显式 slug（语法/保留字）；返回去空白后的值。 */
export function validateSubmittedSlug(slug, errors) {
  const value = String(slug ?? '').trim();
  if (!value) return '';
  if (!isValidSlug(value) || isReservedSlug(value)) {
    errors.push('公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符');
  }
  return value;
}

function jsonString(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

export function resourceContentStatsBytes(row) {
  return Buffer.byteLength(String(row?.content || ''), 'utf8');
}

export function parseJsonColumn(value, fallback) {
  return jsonString(value, fallback);
}

/** AI 用量（day/month），周期按北京时间；无数据返回零结构。 */
export function readBudgetUsage(db, scopeType, scopeId, periodType, now = Date.now()) {
  const range = budgetPeriodRange(periodType, now);
  const row = db
    .prepare(
      `SELECT * FROM ai_usage_counters
        WHERE scope_type = ? AND scope_id = ? AND period_type = ? AND period_key = ?`,
    )
    .get(String(scopeType), Number(scopeId), String(periodType), String(range.key));
  return { ...usageFromRow(row), periodType, periodKey: range.key, resetAtMs: range.resetAtMs };
}

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function usageFromRow(row) {
  const tokensIn = finite(row?.tokens_in);
  const tokensOut = finite(row?.tokens_out);
  return {
    tokensIn,
    tokensOut,
    tokens: tokensIn + tokensOut,
    requests: finite(row?.requests),
    billableRequests: finite(row?.billable_requests),
    cost: finite(row?.cost),
    costUnknown: finite(row?.cost_unknown),
    characters: finite(row?.characters),
    audioSeconds: finite(row?.audio_seconds),
    images: finite(row?.images),
    videoSeconds: finite(row?.video_seconds),
    estimatedRequests: finite(row?.estimated_requests),
    softAlertAt: row?.soft_alert_at || '',
    hardAlertAt: row?.hard_alert_at || '',
    updatedAt: row?.updated_at || '',
  };
}

/** 24h 内 TVBox 直播频道缓存行（派生表，读取不写业务表）。 */
export function listCachedTvboxChannels(db, resourceId, now = Date.now()) {
  const since = new Date(Number(now) - 24 * 60 * 60 * 1000).toISOString();
  return db
    .prepare(
      `SELECT * FROM tvbox_live_channels
        WHERE resource_id = ? AND created_at >= ?
        ORDER BY id ASC`,
    )
    .all(Number(resourceId), since);
}

/** 规则格式预览需要的最小聚合行（只读，不含 token 的返回由路由负责）。 */
export function findAggregateRowForPreview(db, id) {
  return (
    db
      .prepare(
        `SELECT id, slug, name, kind, rule_ids, config, enabled, updated_at
           FROM aggregates WHERE id = ?`,
      )
      .get(Number(id)) || null
  );
}

export function listRuleRowsByIds(db, ids) {
  const list = Array.isArray(ids) ? ids.map(Number).filter((id) => id > 0) : [];
  if (!list.length) return [];
  const placeholders = list.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT id, name, slug, kind, rule_type, content, enabled, updated_at
         FROM resources WHERE id IN (${placeholders}) ORDER BY id ASC`,
    )
    .all(...list);
}
