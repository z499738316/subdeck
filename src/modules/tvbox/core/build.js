import { buildSlug, ensureUnique } from '../../../shared/slug.js';
import { fetchRemoteText } from './fetch.js';
import { decodeTvboxPayload, parseTvboxJson } from './json.js';
import { MULTI_REPO_CONCURRENCY, TVBOX_MAX_EXPANDED_SOURCES } from './constants.js';
import {
  buildConfigFromSpec,
  mergeSites,
  mergeTopLevel,
  normalizeMultiRepoChildren,
  normalizeTvboxSpec,
  prepareSource,
  resolveRelativeTvboxUrls,
} from './shared-deps.js';
import { isTvboxMultiRepo, validateTvboxConfig } from './validate.js';

/*
 * buildTvboxConfig 的依赖装配（S6-6b-2 自 src/tvbox.js 移出）。
 * 私有依赖以冻结对象注入 modules/tvbox/config/（S4-7 模式），新目录不反向引用根门面；
 * fetchRemoteText 及其 SSRF/超时/重定向/大小上限安全链在 core/fetch.js。
 */

async function mapWithConcurrency(items, limit, worker) {
  if (!items.length) return [];
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/*
 * TVBox 渲染期 site key 前缀：复用唯一内核，显式 maxLength=24（既有上限），
 * 空名称回退 src-<index+1>，冲突后缀 -2。结果只用于本次渲染，不落库。
 */
function uniqueSourceSlug(value, index, usedSlugs) {
  const base = buildSlug({ name: value, prefix: 'src', id: index + 1, maxLength: 24 });
  const slug = ensureUnique(base, (candidate) => usedSlugs.has(candidate), { maxLength: 24 });
  usedSlugs.add(slug);
  return slug;
}

function sourceOrigin(value) {
  try {
    return new URL(value).origin;
  } catch {
    return '';
  }
}

const CONFIG_DEPS = Object.freeze({
  normalizeTvboxSpec,
  isTvboxMultiRepo,
  validateTvboxConfig,
  resolveRelativeTvboxUrls,
  normalizeMultiRepoChildren,
  mapWithConcurrency,
  fetchRemoteText,
  decodeTvboxPayload,
  parseTvboxJson,
  uniqueSourceSlug,
  prepareSource,
  mergeSites,
  mergeTopLevel,
  sourceOrigin,
  MULTI_REPO_CONCURRENCY,
  TVBOX_MAX_EXPANDED_SOURCES,
});

/**
 * 拉取并合并所有源。
 * resolveResource 用于读取 Sub-Deck 内已有的 tvbox_json 自定义资源。
 */
export async function buildTvboxConfig(spec, { resolveResource } = {}) {
  return buildConfigFromSpec(spec, resolveResource, CONFIG_DEPS);
}
