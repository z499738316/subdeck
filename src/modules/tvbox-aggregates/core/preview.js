import { findResourceById } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { normalizeTvboxSpec, parseTvboxSpecContent } from '../../../tvbox.js';
import { buildTvboxIndex } from './shared-deps.js';

/*
 * TVBox 聚合预览（S6-6b-2 自 src/tvbox-aggregates.js 移出）。
 * 只构建、不写缓存、不改公开链接；错误码 400 与返回键序同 base。
 */

/** “预览多仓”：只构建，不写缓存，不改公开链接。 */
export function previewTvboxAggregate(input, publicBaseUrl = '', aggregate = null) {
  let parsed;
  if (typeof input === 'string') {
    parsed = parseTvboxSpecContent(input);
  } else {
    parsed = normalizeTvboxSpec(input || {});
  }
  if (parsed.errors.length) {
    throw new HttpError(400, parsed.errors[0], {
      errors: parsed.errors,
      warnings: parsed.warnings,
    });
  }

  const result = buildTvboxIndex(parsed.value, {
    resolveResource: findResourceById,
    publicBaseUrl,
    aggregate,
  });
  return {
    config: result.config,
    urls: result.entries.map((entry) => ({
      name: entry.name,
      url: entry.url,
      resourceName: entry.resourceName || '',
      multiRepo: Boolean(entry.multiRepo),
    })),
    stats: result.stats,
    warnings: result.warnings,
    sourceErrors: result.sourceErrors,
    sources: result.sources,
    bytes: result.stats.bytes,
  };
}
