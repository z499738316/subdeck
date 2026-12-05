/*
 * Legado 书源合并实现（S6-6b-3 自 src/legado.js 移出，owner=src/legado.js）。
 *
 * 只做 JSON 解析/字段校验/按 bookSourceUrl 去重，不执行书源中的任何 JS。
 * mergeBookSources 按原求值顺序/异常文案/返回键序分段：收集（遍历/跳过/去重/统计）
 * → 空结果错误 → 组返回；解析/唯一标识仍由 ../parse/ 经 ./shared-deps.js 提供。
 */
import { HttpError } from '../../../infra/errors.js';
import { parseBookSourceDocument, sourceKey } from './shared-deps.js';

export const LEGADO_BOOK_SOURCE_KIND = 'legado_book_source';
export const LEGADO_BOOK_SOURCE_CONTENT_TYPE = 'application/json; charset=utf-8';

/** 输出 Legado 可直接导入的格式化 JSON 数组。 */
export function stringifyBookSources(items) {
  return `${JSON.stringify(Array.isArray(items) ? items : [], null, 2)}\n`;
}

/** 按资源顺序收集书源，重复 bookSourceUrl 保留最先出现的书源。 */
function collectBookSourceEntries(resources) {
  const merged = [];
  const seen = new Set();
  const included = [];
  const skipped = [];
  let duplicates = 0;
  let lastModified = 0;

  for (const resource of resources) {
    if (!resource || resource.kind !== LEGADO_BOOK_SOURCE_KIND) continue;
    if (!resource.enabled) {
      skipped.push({ name: resource.name, reason: '已停用' });
      continue;
    }
    const resourceUpdated = Date.parse(resource.updatedAt || '') || 0;
    if (resourceUpdated > lastModified) lastModified = resourceUpdated;

    let parsed;
    try {
      parsed = parseBookSourceDocument(resource.content, `书源「${resource.name}」`);
    } catch (err) {
      skipped.push({ name: resource.name, reason: err.message || '内容无法解析' });
      continue;
    }
    if (parsed.errors.length) {
      skipped.push({ name: resource.name, reason: parsed.errors[0] });
      continue;
    }

    let added = 0;
    for (const item of parsed.items) {
      const key = sourceKey(item);
      if (seen.has(key)) {
        duplicates += 1;
        continue;
      }
      seen.add(key);
      merged.push(item);
      added += 1;
    }
    included.push({ name: resource.name, bookSources: added });
  }

  return { merged, included, skipped, duplicates, lastModified };
}

function throwBookSourceMergeError(label, skipped) {
  const reason = skipped.length
    ? `${label}没有可用书源：${skipped.map((item) => `${item.name}（${item.reason}）`).join('、')}`
    : `${label}中没有启用中的书源`;
  throw new HttpError(502, reason, { skipped });
}

/** 合并多个书源资源：按资源顺序收集，重复 bookSourceUrl 保留最先出现的书源。 */
export function mergeBookSources(resources, { label = '书源订阅' } = {}) {
  const { merged, included, skipped, duplicates, lastModified } =
    collectBookSourceEntries(resources);
  if (!merged.length) throwBookSourceMergeError(label, skipped);

  return {
    content: stringifyBookSources(merged),
    contentType: LEGADO_BOOK_SOURCE_CONTENT_TYPE,
    lastModified,
    stats: {
      resources: included.length,
      bookSources: merged.length,
      duplicates,
      skipped: skipped.length,
    },
    included,
    skipped,
  };
}
