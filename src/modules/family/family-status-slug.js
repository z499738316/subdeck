import { HttpError } from '../../errors.js';
import { isReservedSlug, isValidSlug } from '../../shared/slug.js';

export const STATUS_PAGE_DEFAULT_SLUG = 'status';

/*
 * 校验家庭状态页 slug（显式提交路径）：
 * - 空值返回 ''，由 updateFamilyStatusPage 决定是否回退默认值；
 * - 非空值必须是统一规则下的合法 slug 且非保留字，否则 400；
 * - 已合法值原样保留（规范化幂等）；历史值的规范化由迁移脚本负责。
 */
export function statusPageSlug(value) {
  const slug = String(value ?? '').trim();
  if (!slug) return '';
  if (!isValidSlug(slug) || isReservedSlug(slug)) {
    throw new HttpError(400, '状态页路径只能包含小写字母、数字和短横线，且不超过 56 个字符');
  }
  return slug;
}
