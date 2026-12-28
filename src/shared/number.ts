/**
 * 解析正整数（跨域单副本，S6-Opt-5 D3）；空值返回 fallback，非法值返回 null。
 */
export function parsePositiveInt(value: unknown, fallback: number | null = null): number | null {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/**
 * 触发器日上限严格解析（m4 终审修复：单一实现，跨 settings 视图与调度消费两端）——
 * 只接受十进制 1–3 位整数文本（拒绝 '1e9' / 'Infinity' / '0x10' 等 Number() 宽松形态），
 * 合法值 clamp 到 [1, hardCap]，非法或缺省回落 fallback（绝不解释为无上限）。
 */
export function parseTriggerDailyRunLimit(raw: unknown, fallback: number, hardCap: number): number {
  if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw)) return fallback;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1) return fallback;
  return Math.min(num, hardCap);
}
