/*
 * 访问日志上下文（http 与 modules 共用）：路由处理器把 kind/target/slug/variant
 * 挂到 raw response 上；access-log 在 finalize 时读取。只影响日志字段。
 */
const ACCESS_CONTEXT = Symbol('subdeckAccessContext');

/**
 * 合并写入访问日志上下文；patch 为空时保持原值。
 * @param {Record<symbol, Record<string, unknown>>} raw http 响应对象
 * @param {Record<string, unknown>} [patch]
 * @returns {void}
 */
export function setAccessContext(raw, patch) {
  const current = raw[ACCESS_CONTEXT] || {};
  raw[ACCESS_CONTEXT] = { ...current, ...(patch || {}) };
}

/**
 * 读取访问日志上下文；未设置时返回空对象。
 * @param {Record<symbol, Record<string, unknown>>} raw http 响应对象
 * @returns {Record<string, unknown>}
 */
export function readAccessContext(raw) {
  return raw?.[ACCESS_CONTEXT] || {};
}

export { ACCESS_CONTEXT };
