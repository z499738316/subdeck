/*
 * 聚合展示纯函数（AI 工具专用）。
 *
 * 与 src/modules/aggregates/core/formats.js 的 aggregatePublicPath、rows.js 的
 * aggregateSubscriptionNames 逐行为等价；不直接 import 这两个模块，是因为
 * aggregates/core 的 shared-deps 会静态拉到旧 db/substore，破坏 AI 工具
 * 纯入口的依赖边界。待 3.0 聚合域提供纯叶子后改回引用。
 */
import { normalizeRuleType } from '../legado/rules/index.js';

export function aggregatePublicPath(aggregate) {
  if (aggregate?.kind === 'profile') return `/profile/${aggregate?.slug || ''}.yaml`;
  if (aggregate?.kind === 'rules') {
    const ruleType = normalizeRuleType(aggregate?.config?.ruleType);
    if (ruleType === 'replace') return `/rules/replacerule/${aggregate.slug}.json`;
    if (ruleType === 'toc') return `/rules/tocrule/${aggregate.slug}.json`;
    return `/rules/proxy/${aggregate.slug}.list`;
  }
  if (aggregate?.kind === 'tvbox') return `/tvbox/${aggregate.slug}.json`;
  if (aggregate?.kind === 'book_source') return `/booksource/${aggregate.slug}.json`;
  if (aggregate?.kind === 'ai') return `/cc/${aggregate.slug}`;
  if (aggregate?.kind === 'file') {
    if (aggregate.config?.format === 'opml') return `/opml/${aggregate.slug}.xml`;
    if (aggregate.config?.format === 'raw') return `/raw/${aggregate.slug}.txt`;
    // 已存格式损坏时不下发可命中的路径（fail-closed）。
    return '';
  }
  return `/sub/${aggregate?.slug || ''}`;
}

export function aggregateSubscriptionNames(aggregate) {
  const raw = aggregate?.config?.subscriptions;
  if (!Array.isArray(raw)) return [];
  const names = [];
  for (const item of raw) {
    const name =
      item && typeof item === 'object' ? String(item.name ?? '').trim() : String(item ?? '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}
