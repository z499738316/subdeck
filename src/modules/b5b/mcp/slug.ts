/* B5b MCP slug 规则（注入 repo）：沿用 shared/slug.js，冲突转 409，非法 400。 */
import { HttpError } from '../../../infra/errors.js';
import { buildSlug, ensureUnique, isReservedSlug, isValidSlug } from '../../../shared/slug.js';
import type { McpRepository } from './repository.js';

/** slug 校验结果（ok=false 时 reason 为 empty/too_long/format/reserved）。 */
export type McpSlugValidation =
  | { ok: true; value: string; reason?: undefined }
  | { ok: false; reason: string; value?: undefined };

export function validateMcpSlug(value: unknown): McpSlugValidation {
  const slug = String(value ?? '').trim();
  if (!slug) return { ok: false, reason: 'empty' };
  if (slug.length > 56) return { ok: false, reason: 'too_long' };
  if (!isValidSlug(slug, 56)) return { ok: false, reason: 'format' };
  if (isReservedSlug(slug)) return { ok: false, reason: 'reserved' };
  return { ok: true, value: slug };
}

export function assertMcpSlug(value: unknown): string {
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

export function generateMcpSlug({
  name,
  prefix,
  id,
  exists,
}: {
  name: unknown;
  prefix: string;
  id: number;
  exists: (candidate: string) => boolean;
}): string {
  try {
    const base = buildSlug({ name, prefix, id, maxLength: 56 });
    return ensureUnique(base, exists, { maxLength: 56 });
  } catch (raw) {
    // 异常对象边界：catch 变量为 unknown，仅按原逻辑读取可选 code。
    const err = raw as { code?: unknown } | null | undefined;
    if (err?.code === 'SLUG_COLLISION_EXHAUSTED') {
      throw new HttpError(409, 'slug 冲突过多，请修改名称后重试', {
        code: 'slug_conflict',
      });
    }
    throw err;
  }
}

export function nextResourceId(repo: McpRepository): number {
  return Number(
    (
      repo.db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS next FROM mcp_servers').get() as {
        next: number;
      }
    ).next,
  );
}

export function nextAggregationId(repo: McpRepository): number {
  return Number(
    (
      repo.db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS next FROM mcp_aggregations').get() as {
        next: number;
      }
    ).next,
  );
}

export function nextMemberId(repo: McpRepository, aggregationId: unknown): number {
  return Number(
    (
      repo.db
        .prepare(
          'SELECT COALESCE(MAX(id), 0) + 1 AS next FROM mcp_aggregation_servers WHERE aggregation_id = ?',
        )
        .get(Number(aggregationId)) as { next: number }
    ).next,
  );
}
