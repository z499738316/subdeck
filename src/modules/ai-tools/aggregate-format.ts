/*
 * 聚合展示纯函数（AI 工具专用）。
 *
 * 与 src/modules/aggregates/core/formats.js 的 aggregatePublicPath、rows.js 的
 * aggregateSubscriptionNames 逐行为等价；不直接 import 这两个模块，是因为
 * aggregates/core 的 shared-deps 会静态拉到旧 db/substore，破坏 AI 工具
 * 纯入口的依赖边界。待 3.0 聚合域提供纯叶子后改回引用。
 */
import { normalizeRuleType } from '../legado/rules/index.js';

/** 聚合配置视图：只读取公开路径与订阅名需要的字段（其余由调用方原样持有）。 */
type AggregateConfigView = {
  ruleType?: unknown;
  format?: unknown;
  subscriptions?: unknown;
};

/** 聚合行视图：kind/slug 为运行期判定字段，config 可缺省。 */
type AggregateView =
  | {
      kind?: unknown;
      slug?: unknown;
      config?: AggregateConfigView | null;
    }
  | null
  | undefined;

export function aggregatePublicPath(aggregate: AggregateView): string {
  if (aggregate?.kind === 'profile') return `/profile/${aggregate?.slug || ''}`;
  if (aggregate?.kind === 'rules') {
    const ruleType = normalizeRuleType(aggregate?.config?.ruleType);
    if (ruleType === 'replace') return `/rules/replacerule/${aggregate.slug}`;
    if (ruleType === 'toc') return `/rules/tocrule/${aggregate.slug}`;
    return `/rules/proxy/${aggregate.slug}`;
  }
  if (aggregate?.kind === 'tvbox') return `/tvbox/${aggregate.slug}`;
  if (aggregate?.kind === 'book_source') return `/booksource/${aggregate.slug}`;
  if (aggregate?.kind === 'ai') return `/ai/${aggregate.slug}`;
  if (aggregate?.kind === 'file') {
    if (aggregate.config?.format === 'opml') return `/opml/${aggregate.slug}`;
    if (aggregate.config?.format === 'raw') return `/raw/${aggregate.slug}`;
    // 已存格式损坏时不下发可命中的路径（fail-closed）。
    return '';
  }
  return `/sub/${aggregate?.slug || ''}`;
}

export function aggregateSubscriptionNames(aggregate: AggregateView): string[] {
  const raw = aggregate?.config?.subscriptions;
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const item of raw) {
    const name =
      item && typeof item === 'object'
        ? // 边界：订阅项既有对象形态（{ name }）；只读取既有 name 字段。
          String((item as { name?: unknown }).name ?? '').trim()
        : String(item ?? '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}
