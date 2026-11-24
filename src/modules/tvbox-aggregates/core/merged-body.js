import { findResourceById } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { buildTvboxConfig } from '../../../tvbox.js';
import { cacheSignature, mergedInflight, mergedMemory, parseAggregateSpec } from './cache.js';

/*
 * TVBox 兼容单仓输出（S6-6b-2 自 src/tvbox-aggregates.js 移出；base 64 行按原求值
 * 顺序/异常文案/返回键序分段 ≤60）。主链接仍以多仓索引为准；单仓结果只入内存缓存，
 * 避免两种格式互相覆盖；stale 失败回退语义不变。
 */

/**
 * 兼容单仓输出。部分只认 sites、lives 的旧客户端不支持多仓 urls；
 * 主链接保持多仓索引不变，通过 ?format=single 提供合并后的单仓。
 */
export async function buildTvboxMergedBody(aggregate, { force = false } = {}) {
  const spec = parseAggregateSpec(aggregate);
  if (spec.errors.length) {
    throw new HttpError(500, `TVBox 聚合配置无效：${spec.errors[0]}`, {
      errors: spec.errors,
      warnings: spec.warnings,
    });
  }
  const signature = cacheSignature(spec, 'single');
  const ttlMs = spec.value.options.cacheTtl * 1000;
  const now = Date.now();

  if (!force) {
    const hit = mergedMemory.get(aggregate.id);
    if (hit && hit.signature === signature && now - hit.at < ttlMs) {
      return { ...hit, cache: hit.stale ? 'stale' : 'memory' };
    }
  }

  let task = mergedInflight.get(signature);
  if (!task) {
    task = buildMergedEntry({ aggregate, spec, signature });
    mergedInflight.set(signature, task);
  }

  try {
    return await task;
  } finally {
    if (mergedInflight.get(signature) === task) mergedInflight.delete(signature);
  }
}

async function buildMergedEntry({ aggregate, spec, signature }) {
  try {
    const result = await buildTvboxConfig(spec.value, {
      resolveResource: findResourceById,
    });
    const body = `${JSON.stringify(result.config)}\n`;
    const previous = mergedMemory.get(aggregate.id);
    const entry = {
      body,
      cachedAt:
        previous?.signature === signature && previous.body === body
          ? previous.cachedAt
          : new Date().toISOString(),
      stale: false,
      cache: 'fresh',
      stats: result.stats,
      warnings: result.warnings,
      sourceErrors: result.sourceErrors,
    };
    mergedMemory.set(aggregate.id, { ...entry, signature, at: Date.now() });
    return entry;
  } catch (err) {
    const hit = mergedMemory.get(aggregate.id);
    if (hit?.signature === signature && hit.body) {
      return {
        ...hit,
        stale: true,
        cache: 'stale',
        sourceErrors: [err instanceof Error ? err.message : String(err)],
      };
    }
    throw err;
  }
}
