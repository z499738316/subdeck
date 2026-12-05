/* B5b MCP slug 规则（注入 repo）：沿用 shared/slug.js，冲突转 409，非法 400。 */
import { HttpError } from '../../../infra/errors.js';
import { buildSlug, ensureUnique, isReservedSlug, isValidSlug } from '../../../shared/slug.js';

export function validateMcpSlug(value) {
  const slug = String(value ?? '').trim();
  if (!slug) return { ok: false, reason: 'empty' };
  if (slug.length > 56) return { ok: false, reason: 'too_long' };
  if (!isValidSlug(slug, 56)) return { ok: false, reason: 'format' };
  if (isReservedSlug(slug)) return { ok: false, reason: 'reserved' };
  return { ok: true, value: slug };
}

export function assertMcpSlug(value) {
  const result = validateMcpSlug(value);
  if (!result.ok) {
    throw new HttpError(
      400,
      'slug 需为 1–56 位小写字母/数字，可含连字符，首尾不能为连字符，且不能使用保留字',
      {
        code: result.reason === 'reserved' ? 'reserved_slug' : 'invalid_slug',
        fieldErrors: [{ path: 'body.slug', message: 'slug 不合法' }],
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
        code: 'slug_conflict',
      });
    }
    throw err;
  }
}

export function nextResourceId(repo) {
  return Number(
    repo.db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS next FROM mcp_servers').get().next,
  );
}

export function nextAggregationId(repo) {
  return Number(
    repo.db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS next FROM mcp_aggregations').get().next,
  );
}

export function nextMemberId(repo, aggregationId) {
  return Number(
    repo.db
      .prepare(
        'SELECT COALESCE(MAX(id), 0) + 1 AS next FROM mcp_aggregation_servers WHERE aggregation_id = ?',
      )
      .get(Number(aggregationId)).next,
  );
}
