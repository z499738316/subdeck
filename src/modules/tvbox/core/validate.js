import { HttpError } from '../../../infra/errors.js';
import { normalizeMultiRepoChildren } from './shared-deps.js';

/*
 * TVBox 配置结构校验（S6-6b-2 自 src/tvbox.js 移出）。
 * 校验顺序、错误码与文案与 base 完全一致：对象/urls 形状、多仓放行、字段数组与
 * sites/lives 必需项；多仓索引归一化只保留 name / url。
 */

export function isTvboxMultiRepo(config) {
  return Boolean(
    config &&
    typeof config === 'object' &&
    !Array.isArray(config) &&
    Array.isArray(config.urls) &&
    config.urls.length,
  );
}

export function validateTvboxConfig(config, label = 'TVBox 配置', { allowMultiRepo = false } = {}) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new HttpError(502, `${label}必须是一个 JSON 对象`);
  }
  if (config.urls !== undefined && !Array.isArray(config.urls)) {
    throw new HttpError(502, `${label}的 urls 必须是数组`);
  }
  if (isTvboxMultiRepo(config)) {
    if (!allowMultiRepo) {
      throw new HttpError(
        502,
        `${label}是多仓配置（urls），请保存为 TVBox 源，再由 TVBox 聚合展开`,
      );
    }
    return config;
  }
  for (const field of ['sites', 'lives', 'parses']) {
    if (config[field] !== undefined && !Array.isArray(config[field])) {
      throw new HttpError(502, `${label}的 ${field} 必须是数组`);
    }
  }
  if (!Array.isArray(config.sites) && !Array.isArray(config.lives)) {
    throw new HttpError(502, `${label}中既没有 sites 也没有 lives`);
  }
  return config;
}

/**
 * 多仓索引只保留客户端需要的 name / url。用于 TVBox 聚合输出和资源导入，
 * 不访问子地址，也不要求子资源当前可访问。
 */
export function normalizeTvboxMultiRepoUrls(
  rawUrls,
  { baseUrl = '', label = 'TVBox 多仓', warnings = [] } = {},
) {
  return normalizeMultiRepoChildren(rawUrls, baseUrl, label, {}, warnings).map(({ name, url }) => ({
    name,
    url,
  }));
}
