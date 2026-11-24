/*
 * family 状态页渲染接线（S6-6b-3）：familyStatusPageData/FAMILY_STATUSES/
 * FAMILY_STATUS_LABELS 经冻结 deps 注入 ../render/，工厂只在导入期调用一次。
 * 公开入口在禁用、路径不匹配或 token 错误时一律返回 null（调用方回 404）。
 */
import { FAMILY_STATUSES, FAMILY_STATUS_LABELS } from './constants.js';
import { createFamilyRender } from './shared-deps.js';
import { familyStatusPageData, validateFamilyStatusPageToken } from './status-page.js';

const FAMILY_RENDER_DEPS = Object.freeze({
  familyStatusPageData,
  FAMILY_STATUSES,
  FAMILY_STATUS_LABELS,
});
const { renderFamilyStatusPageHtml: renderFamilyStatusPageHtmlImpl } =
  createFamilyRender(FAMILY_RENDER_DEPS);

export function renderFamilyStatusPageHtml() {
  return renderFamilyStatusPageHtmlImpl();
}

/** 公开入口：禁用、路径不匹配或 token 错误一律返回 null（调用方回 404）。 */
export function getPublicFamilyStatusPage(slug, token) {
  if (!validateFamilyStatusPageToken(slug, token)) return null;
  return renderFamilyStatusPageHtml();
}
