import { HttpError } from '../errors.js';

/**
 * 解码路由中的订阅/组合名称（来自正则捕获组）。
 *
 * 名称直接出现在 `/api/substore/subscriptions/:name` 与 `/api/subscription-checks/...`
 * 等路由里，非法百分号编码统一按 400 处理，保持迁移前文案。
 */
export function decodeName(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, '名称格式不正确');
  }
}
