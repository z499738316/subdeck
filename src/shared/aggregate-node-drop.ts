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

const FIELDS: ReadonlyArray<readonly [keyof typeof NODE_DROP_LIMITS, string]> = Object.freeze([
  ['minCount', '最少减少节点数需为 1–10000 的整数。'],
  ['minPercent', '最少减少比例需为 1–100% 的整数。'],
  ['cooldownHours', '通知冷却需为 1–168 小时的整数。'],
]);

interface NodeDropValue {
  enabled: boolean;
  [key: string]: unknown;
}

interface NodeDropError {
  field: string;
  message: string;
}

/**
 * 把任意值收窄为普通对象；非对象/数组回落空对象。
 */
function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>) // 边界：仅此处把已判定的普通对象收窄为索引对象
    : {};
}

/**
 * 读取闭区间内的整数；非法时返回 fallback 并标记 ok=false。
 */
function readInteger(
  value: unknown,
  [min, max]: readonly number[],
  fallback: number,
): { ok: boolean; value: number } {
  const number = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isInteger(number) || number < min || number > max)
    return { ok: false, value: fallback };
  return { ok: true, value: number };
}

/**
 * 归一化配置。返回 { value, errors }；errors 为 [{ field, message }]，field 相对 config.nodeDrop。
 * strict 为 true（开启）时非法值报错；关闭时只回落默认值。
 */
export function normalizeNodeDropConfig(
  raw: unknown,
  { strict = false }: { strict?: boolean } = {},
): { value: NodeDropValue; errors: NodeDropError[] } {
  const source = asObject(raw);
  const enabled = source.enabled === true;
  const errors: NodeDropError[] = [];
  const value: NodeDropValue = { enabled };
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
 */
export function readNodeDropConfig(config: unknown): Record<string, unknown> {
  return normalizeNodeDropConfig(asObject(config).nodeDrop, { strict: false }).value;
}
