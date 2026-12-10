import { createHash } from 'node:crypto';

/*
 * 聚合内 provider / 子地址的不透明 key（profile 规则集、TVBox 单配置）。
 *
 * 生成方（YAML/JSON 构造）与解析方（公开路由）共用本函数：同配置同 key，
 * key 只含小写十六进制，不含资源 slug/id/token，无法从公开 URL 反推成员。
 */
/**
 * 计算聚合内 provider / 子地址的不透明 key；非法入参返回空串。
 * @param {string | number} scopeId
 * @param {string} entryType
 * @param {unknown} entryId
 * @returns {string}
 */
export function aggregateProviderKey(scopeId, entryType, entryId) {
  const scope = typeof scopeId === 'number' ? String(scopeId) : String(scopeId ?? '').trim();
  const id = Number(entryId);
  if (!scope || (typeof scopeId === 'number' && (!Number.isInteger(scopeId) || scopeId <= 0))) {
    return '';
  }
  if (!Number.isInteger(id) || id <= 0) return '';
  const type = String(entryType || '')
    .trim()
    .toLowerCase();
  if (!/^[a-z-]+$/.test(type)) return '';
  return createHash('sha1').update(`${scope}:${type}:${id}`).digest('hex').slice(0, 16);
}

/**
 * YAML 里的 provider 名称/落盘文件名：不暴露来源 slug；非法 key 返回空串。
 * @param {unknown} key
 * @returns {string}
 */
export function aggregateProviderName(key) {
  return /^[a-z0-9]{8,32}$/.test(String(key || '')) ? `rules_${key}` : '';
}
