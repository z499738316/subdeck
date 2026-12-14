import { HttpError } from '../../../infra/errors.js';
import { normalizeMultiRepoChildren } from './shared-deps.js';

/*
 * TVBox 配置结构校验（S6-6b-2 自 src/tvbox.js 移出）。
 * 校验顺序、错误码与文案与 base 完全一致：对象/urls 形状、多仓放行、字段数组与
 * sites/lives 必需项；多仓索引归一化只保留 name / url。
 */

export function isTvboxMultiRepo(config: unknown): boolean {
  // 边界：config 为外部配置对象；base 直接读取 urls。
  const view = config as Record<string, unknown> | null | undefined;
  return Boolean(
    view &&
    typeof view === 'object' &&
    !Array.isArray(view) &&
    Array.isArray(view.urls) &&
    view.urls.length,
  );
}

export function validateTvboxConfig(
  config: unknown,
  label = 'TVBox 配置',
  { allowMultiRepo = false }: { allowMultiRepo?: boolean } = {},
): unknown {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new HttpError(502, `${label}必须是一个 JSON 对象`);
  }
  // 边界：config 已判定为非 null 非数组对象；base 直接读取 urls/sites/lives/parses。
  const view = config as Record<string, unknown>;
  if (view.urls !== undefined && !Array.isArray(view.urls)) {
    throw new HttpError(502, `${label}的 urls 必须是数组`);
  }
  if (isTvboxMultiRepo(view)) {
    if (!allowMultiRepo) {
      throw new HttpError(
        502,
        `${label}是多仓配置（urls），请保存为 TVBox 源，再由 TVBox 聚合展开`,
      );
    }
    return config;
  }
  for (const field of ['sites', 'lives', 'parses']) {
    if (view[field] !== undefined && !Array.isArray(view[field])) {
      throw new HttpError(502, `${label}的 ${field} 必须是数组`);
    }
  }
  if (!Array.isArray(view.sites) && !Array.isArray(view.lives)) {
    throw new HttpError(502, `${label}中既没有 sites 也没有 lives`);
  }
  return config;
}

/**
 * 多仓索引只保留客户端需要的 name / url。用于 TVBox 聚合输出和资源导入，
 * 不访问子地址，也不要求子资源当前可访问。
 */
export function normalizeTvboxMultiRepoUrls(
  rawUrls: unknown,
  {
    baseUrl = '',
    label = 'TVBox 多仓',
    warnings = [],
  }: { baseUrl?: string; label?: string; warnings?: string[] } = {},
): Array<{ name: string; url: string }> {
  return normalizeMultiRepoChildren(rawUrls, baseUrl, label, {}, warnings).map(({ name, url }) => ({
    name,
    url,
  }));
}
