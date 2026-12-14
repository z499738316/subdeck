/*
 * 访问日志上下文（http 与 modules 共用）：路由处理器把 kind/target/slug/variant
 * 挂到 raw response 上；access-log 在 finalize 时读取。只影响日志字段。
 */
const ACCESS_CONTEXT = Symbol('subdeckAccessContext');

interface AccessContextPatch {
  [key: string]: unknown;
}

interface AccessContextCarrier {
  [key: symbol]: AccessContextPatch | undefined;
}

/**
 * 合并写入访问日志上下文；patch 为空时保持原值。
 */
export function setAccessContext(raw: AccessContextCarrier, patch?: AccessContextPatch): void {
  const current = raw[ACCESS_CONTEXT] || {};
  raw[ACCESS_CONTEXT] = { ...current, ...(patch || {}) };
}

/**
 * 读取访问日志上下文；未设置时返回空对象。
 */
export function readAccessContext(
  raw: AccessContextCarrier | null | undefined,
): AccessContextPatch {
  return raw?.[ACCESS_CONTEXT] || {};
}

export { ACCESS_CONTEXT };
