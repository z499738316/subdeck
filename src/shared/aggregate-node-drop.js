/*
 * 订阅聚合「节点骤降通知」配置（4.9.0 纯函数）：
 * 默认关闭；绝对/相对阈值与冷却只在开启时严格校验。
 * 关闭时保留合法值、非法值回落默认，不阻止保存。
 */

export const DEFAULT_NODE_DROP = Object.freeze({
  enabled: false,
  minCount: 5,
  minPercent: 20,
  cooldownHours: 6,
});

export const NODE_DROP_LIMITS = Object.freeze({
  minCount: [1, 10000],
  minPercent: [1, 100],
  cooldownHours: [1, 168],
});

/** @type {ReadonlyArray<readonly [keyof typeof NODE_DROP_LIMITS, string]>} */
const FIELDS = Object.freeze([
  ['minCount', '最少减少节点数需为 1–10000 的整数。'],
  ['minPercent', '最少减少比例需为 1–100% 的整数。'],
  ['cooldownHours', '通知冷却需为 1–168 小时的整数。'],
]);

/**
 * 把任意值收窄为普通对象；非对象/数组回落空对象。
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {};
}

/**
 * 读取闭区间内的整数；非法时返回 fallback 并标记 ok=false。
 * @param {unknown} value
 * @param {readonly number[]} limits
 * @param {number} fallback
 * @returns {{ ok: boolean, value: number }}
 */
function readInteger(value, [min, max], fallback) {
  const number = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isInteger(number) || number < min || number > max)
    return { ok: false, value: fallback };
  return { ok: true, value: number };
}

/**
 * 归一化配置。返回 { value, errors }；errors 为 [{ field, message }]，field 相对 config.nodeDrop。
 * strict 为 true（开启）时非法值报错；关闭时只回落默认值。
 * @param {unknown} raw
 * @param {{ strict?: boolean }} [options]
 * @returns {{ value: Record<string, unknown>, errors: Array<{ field: string, message: string }> }}
 */
export function normalizeNodeDropConfig(raw, { strict = false } = {}) {
  const source = asObject(raw);
  const enabled = source.enabled === true;
  /** @type {Array<{ field: string, message: string }>} */
  const errors = [];
  /** @type {Record<string, unknown> & { enabled: boolean }} */
  const value = { enabled };
  for (const [key, message] of FIELDS) {
    const result = readInteger(source[key], NODE_DROP_LIMITS[key], DEFAULT_NODE_DROP[key]);
    if (!result.ok && (strict || enabled))
      errors.push({ field: `config.nodeDrop.${key}`, message });
    value[key] = result.value;
  }
  return { value, errors };
}

/**
 * 读取已存配置；损坏/缺失按默认关闭处理，不外抛。
 * @param {unknown} config
 * @returns {Record<string, unknown>}
 */
export function readNodeDropConfig(config) {
  return normalizeNodeDropConfig(asObject(config).nodeDrop, { strict: false }).value;
}
