// 书源聚合内容构建（S6-6b-1 自 src/aggregates.js 搬入）。
import {
  LEGADO_BOOK_SOURCE_KIND,
  mergeBookSources,
  stringifyBookSources,
} from '../../../legado.js';
import { getActiveSuspectHashes } from '../../../book-source-checks.js';
import { findResourceById, listResourcesByKind } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { sha1 } from '../../../infra/crypto.js';

/**
 * 合并勾选的书源资源。
 *
 * 输出必须是纯 JSON 数组，不能带注释；按资源顺序收集书源，重复
 * bookSourceUrl 保留最先出现的书源。停用的资源不参与输出。
 */
export function listBookSourceAggregateResources(aggregate) {
  const config = aggregate?.config || {};
  if (config.mode === 'all') {
    // 自动模式按创建顺序读取全部书源合集，保证重复书源始终保留最早创建的那一份。
    return listResourcesByKind(LEGADO_BOOK_SOURCE_KIND);
  }
  const ids = Array.isArray(config.resourceIds) ? config.resourceIds : [];
  const resources = [];
  for (const id of ids) {
    const resource = findResourceById(id);
    if (resource && resource.kind === LEGADO_BOOK_SOURCE_KIND) resources.push(resource);
  }
  return resources;
}

export function buildBookSourceAggregateContent(aggregate) {
  const resources = listBookSourceAggregateResources(aggregate);

  const result = mergeBookSources(resources, {
    label: `书源订阅「${aggregate.name || '未命名'}」`,
  });
  const skipped = result.skipped || [];
  const healthFilter = aggregate?.config?.healthFilter === 'reachable' ? 'reachable' : 'all';
  if (healthFilter !== 'reachable') {
    return {
      content: result.content,
      contentType: result.contentType,
      lastModified: result.lastModified
        ? new Date(result.lastModified).toISOString()
        : aggregate.updatedAt,
      stats: result.stats,
      skipped,
      warnings: skipped.map((item) => `「${item.name}」${item.reason}，已跳过`),
    };
  }

  // reachable：在现有合并/去重之后，仅排除 30 天内明确疑似失效的书源。
  // 未知、未体检、结果过期、已停用条目全部保留；公开请求只读数据库。
  let mergedItems;
  try {
    mergedItems = JSON.parse(result.content);
  } catch {
    throw new HttpError(502, '书源订阅内容生成失败');
  }
  const suspect = getActiveSuspectHashes();
  // 已停用书源条目不参与体检，也没有可信的最新结论，必须原样保留。
  const kept = mergedItems.filter(
    (item) =>
      item?.enabled === false || !suspect.has(sha1(String(item?.bookSourceUrl ?? '').trim())),
  );
  if (!kept.length) {
    throw new HttpError(502, '书源订阅中没有网络可达书源', { excluded: mergedItems.length });
  }
  const excluded = mergedItems.length - kept.length;
  return {
    content: stringifyBookSources(kept),
    contentType: result.contentType,
    lastModified: result.lastModified
      ? new Date(result.lastModified).toISOString()
      : aggregate.updatedAt,
    stats: {
      ...result.stats,
      bookSources: kept.length,
      excluded,
      healthFilter,
    },
    skipped,
    warnings: [
      ...skipped.map((item) => `「${item.name}」${item.reason}，已跳过`),
      ...(excluded ? [`已排除 ${excluded} 条 30 天内疑似失效的书源`] : []),
    ],
  };
}
