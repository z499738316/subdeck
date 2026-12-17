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

/** 资源行投影：调用方传 resources 表行/视图，只读取合并所需字段。 */
type BookSourceResourceView = {
  name?: unknown;
  kind?: unknown;
  content?: unknown;
  enabled?: unknown;
  updatedAt?: string;
};

type BookSourceMergeIncluded = { name: unknown; bookSources: number };

type BookSourceMergeSkipped = { name: unknown; reason: string };

type BookSourceMergeStats = {
  resources: number;
  bookSources: number;
  duplicates: number;
  skipped: number;
};

type BookSourceMergeResult = {
  content: string;
  contentType: string;
  lastModified: number;
  stats: BookSourceMergeStats;
  included: BookSourceMergeIncluded[];
  skipped: BookSourceMergeSkipped[];
};

type CollectedBookSourceEntries = {
  merged: Record<string, unknown>[];
  included: BookSourceMergeIncluded[];
  skipped: BookSourceMergeSkipped[];
  duplicates: number;
  lastModified: number;
};

/** 输出 Legado 可直接导入的格式化 JSON 数组。 */
export function stringifyBookSources(items: unknown): string {
  return `${JSON.stringify(Array.isArray(items) ? items : [], null, 2)}\n`;
}

/** 按资源顺序收集书源，重复 bookSourceUrl 保留最先出现的书源。 */
function collectBookSourceEntries(resources: unknown): CollectedBookSourceEntries {
  const merged: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const included: BookSourceMergeIncluded[] = [];
  const skipped: BookSourceMergeSkipped[] = [];
  let duplicates = 0;
  let lastModified = 0;

  // 边界：调用方传资源行数组；base 直接 for...of（非数组同样抛错）。
  for (const resource of resources as BookSourceResourceView[]) {
    if (!resource || resource.kind !== LEGADO_BOOK_SOURCE_KIND) continue;
    if (!resource.enabled) {
      skipped.push({ name: resource.name, reason: '已停用' });
      continue;
    }
    const resourceUpdated = Date.parse(resource.updatedAt || '') || 0;
    if (resourceUpdated > lastModified) lastModified = resourceUpdated;

    let parsed: ReturnType<typeof parseBookSourceDocument>;
    try {
      parsed = parseBookSourceDocument(resource.content, `书源「${resource.name}」`);
    } catch (err) {
      // 异常对象边界：只读取既有 message 文案，与 base 的 `err.message ||` 一致。
      const message = (err as { message?: string }).message;
      skipped.push({ name: resource.name, reason: message || '内容无法解析' });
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

function throwBookSourceMergeError(label: string, skipped: BookSourceMergeSkipped[]): never {
  const reason = skipped.length
    ? `${label}没有可用书源：${skipped.map((item) => `${item.name}（${item.reason}）`).join('、')}`
    : `${label}中没有启用中的书源`;
  throw new HttpError(502, reason, { skipped });
}

/** 按 choices（首次出现顺序、去重）重排资源；缺失/无效项跳过，其余保持相对顺序。 */
export function orderBookSourceResources<T extends { id?: unknown }>(
  resources: T[],
  choices: unknown,
): T[] {
  const byId = new Map<number, T>();
  for (const resource of resources) {
    const id = Number(resource?.id);
    if (Number.isInteger(id) && id > 0 && !byId.has(id)) byId.set(id, resource);
  }
  const ordered: T[] = [];
  const seen = new Set<number>();
  for (const raw of Array.isArray(choices) ? choices : []) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    const resource = byId.get(id);
    if (resource) ordered.push(resource);
  }
  return ordered;
}

/** 合并多个书源资源：按资源顺序收集，重复 bookSourceUrl 保留最先出现的书源。 */
export function mergeBookSources(
  resources: unknown,
  { label = '书源订阅' }: { label?: string } = {},
): BookSourceMergeResult {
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
