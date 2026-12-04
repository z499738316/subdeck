/*
 * AI 网关第一把启用密钥（有序列表）读取。
 * 单独成文件：避免 http-primitives 把上游密钥（旧 db/crypto）依赖带给纯测试路径。
 */
import { normalizeAiAuthMode } from '../../../shared/ai/protocol/index.js';
import { HttpError } from '../../../errors.js';
import { firstEnabledKey } from '../upstream-keys.js';

/** 返回 { key, id, name }；auth=none 时 key 为空串、id 记 0。 */
export function resourceKey(resource) {
  if (normalizeAiAuthMode(resource.ai?.auth) === 'none') return { key: '', id: 0, name: '' };
  const entry = firstEnabledKey(resource.id);
  if (!entry) {
    throw new HttpError(503, `AI 模型「${resource.name}」还没有配置可用的上游密钥`);
  }
  return { key: entry.key, id: entry.id, name: entry.name };
}
