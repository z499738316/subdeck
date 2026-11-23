import { db } from '../../db.js';
import { HttpError } from '../../errors.js';
import { buildSlug, ensureUnique, isReservedSlug, isValidSlug } from '../../shared/slug.js';

/*
 * MCP 三类对象的 slug 生成：资源、聚合、聚合成员各自独立命名空间。
 * 统一内核是 shared/slug.js；这里只补充下一 id（空名称回退）与冲突转 409。
 */

export function validateMcpSlug(value) {
  const slug = String(value ?? '').trim();
  if (!slug) return { ok: false, reason: 'empty' };
  if (slug.length > 56) return { ok: false, reason: 'too_long' };
  if (!isValidSlug(slug, 56)) return { ok: false, reason: 'format' };
  if (isReservedSlug(slug)) return { ok: false, reason: 'reserved' };
  return { ok: true, value: slug };
}

export function assertMcpSlug(value, { field = 'slug' } = {}) {
  const result = validateMcpSlug(value);
  if (!result.ok) {
    throw new HttpError(
      400,
      'slug 需为 1–56 位小写字母/数字，可含连字符，首尾不能为连字符，且不能使用保留字',
      {
        code: result.reason === 'reserved' ? 'reserved_slug' : 'invalid_slug',
        field,
      },
    );
  }
  return result.value;
}

export function generateMcpSlug({ name, prefix, id, exists }) {
  try {
    const base = buildSlug({ name, prefix, id, maxLength: 56 });
    return ensureUnique(base, exists, { maxLength: 56 });
  } catch (err) {
    if (err?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, 'slug 冲突过多，请修改名称后重试', {
        code: 'SLUG_COLLISION_EXHAUSTED',
        field: 'slug',
      });
    }
    throw err;
  }
}

export function nextMcpServerId() {
  const row = db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS next FROM mcp_servers').get();
  return Number(row.next);
}

export function nextMcpAggregationId() {
  const row = db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS next FROM mcp_aggregations').get();
  return Number(row.next);
}

export function nextAggregationMemberId(aggregationId) {
  const row = db
    .prepare(
      'SELECT COALESCE(MAX(id), 0) + 1 AS next FROM mcp_aggregation_servers WHERE aggregation_id = ?',
    )
    .get(Number(aggregationId));
  return Number(row.next);
}
