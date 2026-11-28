/*
 * normalizeAggregateInput 入口（S4-3 从 src/aggregates.js 搬移）：
 * 公共校验 → 按 kind 分发到各类型分支 → 按原键序组装返回值。
 * kind 只在 createNormalizeContext 里计算一次（更新时取 existing.kind）；
 * 未知 kind 不进入任何分支，collection / config / ruleIds 等原样沿用 existing。
 * src/aggregates.js 以同名再导出，调用方不直接引用本目录。
 */
import { normalizeAi } from './ai.js';
import { normalizeBookSource } from './book-source.js';
import { buildNormalizeResult, createNormalizeContext } from './common.js';
import { normalizeFile } from './file.js';
import { normalizeProfile } from './profile.js';
import { normalizeRules } from './rules.js';
import { normalizeSubstore } from './substore.js';
import { normalizeTvbox } from './tvbox.js';

export function normalizeAggregateInput(input = {}, existing = null) {
  const ctx = createNormalizeContext(input, existing);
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
