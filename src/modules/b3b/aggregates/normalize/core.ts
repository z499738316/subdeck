/*
 * 聚合归一化入口（纯实现，依赖注入）：deps 提供
 * resolveAggregateSlugInput / findResourceById / listResourcesByKind /
 * generateAccessToken / normalizeProfileConfig / normalizeTvboxSpec /
 * BEHAVIORS / FORMATS。
 * 旧门面 wrapper（./index.js）注入旧 db/crypto/门面实现，签名不变。
 */
import { normalizeAi } from './ai.js';
import { normalizeBookSource } from './book-source.js';
import { buildNormalizeResult, createNormalizeContext } from './common.js';
import { normalizeFile } from './file.js';
import { normalizeProfile } from './profile.js';
import { normalizeRules } from './rules.js';
import { normalizeSubstore } from './substore.js';
import { normalizeTvbox } from './tvbox.js';
import type {
  AggregateNormalizeInputLike,
  ExistingAggregateLike,
  NormalizeDepsLike,
} from './common.js';

export function normalizeAggregateWithDeps(
  input: AggregateNormalizeInputLike = {},
  existing: ExistingAggregateLike | null = null,
  deps: NormalizeDepsLike | null = null,
) {
  if (!deps) throw new Error('normalizeAggregateWithDeps 需要 deps');
  const ctx = createNormalizeContext(input, existing, deps);
  const { kind } = ctx;

  if (kind === 'substore') {
    normalizeSubstore(input, existing, ctx);
  } else if (kind === 'rules') {
    normalizeRules(input, existing, ctx);
  } else if (kind === 'tvbox') {
    normalizeTvbox(input, existing, ctx);
  } else if (kind === 'ai') {
    normalizeAi(input, existing, ctx);
  } else if (kind === 'book_source') {
    normalizeBookSource(input, existing, ctx);
  } else if (kind === 'profile') {
    normalizeProfile(input, existing, ctx);
  } else if (kind === 'file') {
    normalizeFile(input, existing, ctx);
  }

  return buildNormalizeResult(ctx);
}
