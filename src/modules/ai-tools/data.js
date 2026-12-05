/*
 * AI 工具数据 seam 解析。
 *
 * 优先级：上下文显式注入的 data（3.0 组合根） > 旧门面绑定的模块级默认
 * provider（service.js） > 旧实现懒加载兜底。
 *
 * 旧测试仍会直接调用单个 handler（不经过 service.js），此时既没有注入
 * data 也没有默认 provider；用 createRequire 按需加载 legacy-data，
 * 保持旧行为。这一兜底是运行时加载，不出现在 core.js 的静态 import 图里；
 * 3.0 组合根只要按接口注入 data，就不会触达旧模块。
 */
import { createRequire } from 'node:module';
import { getDefaultAiToolData } from './default-data.js';

let legacyData = null;
let legacyLoadError = null;

function loadLegacyData() {
  if (legacyData) return legacyData;
  if (legacyLoadError) throw legacyLoadError;
  try {
    const require = createRequire(import.meta.url);
    const module = require('./legacy-data.js');
    legacyData = module.createLegacyToolData();
    return legacyData;
  } catch (err) {
    legacyLoadError = err;
    throw err;
  }
}

/** handler 统一从这里取数据能力；ctx.data 优先。 */
export function resolveToolData(ctx) {
  const injected = ctx?.data;
  if (injected) return injected;
  const fallback = getDefaultAiToolData();
  if (fallback) return fallback;
  return loadLegacyData();
}

/**
 * 随机 slug 的命名空间占用判断。
 *
 * 优先用可选的 resourceSlugTaken；未提供时退回 assertSubmittedResourceSlug
 * （409 = 已占用），这样组合根只实现冻结字段也能得到同样的去重语义。
 */
export function isResourceSlugTaken(data, slug) {
  if (typeof data?.resourceSlugTaken === 'function') return Boolean(data.resourceSlugTaken(slug));
  try {
    data.assertSubmittedResourceSlug(slug);
    return false;
  } catch (err) {
    if (err?.status === 409) return true;
    throw err;
  }
}
