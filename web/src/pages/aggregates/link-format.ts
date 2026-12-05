import type { RuleFormat } from '@/pages/aggregates/aggregate-types';

/** 订阅链接默认格式：无 target 即 mihomo，也是客户端最常用的格式。 */
export const DEFAULT_LINK_FORMAT_ID = 'mihomo';

/** 聚合「订阅链接」弹窗：mihomo 置顶并标默认，其余保持后端 formats 顺序；不修改入参。 */
export function orderLinkFormats(formats: RuleFormat[]): RuleFormat[] {
  const preferred = formats.filter((format) => format.id === DEFAULT_LINK_FORMAT_ID);
  const rest = formats.filter((format) => format.id !== DEFAULT_LINK_FORMAT_ID);
  return [...preferred, ...rest];
}
