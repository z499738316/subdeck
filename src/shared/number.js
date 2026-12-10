/**
 * 解析正整数（跨域单副本，S6-Opt-5 D3）；空值返回 fallback，非法值返回 null。
 * @param {unknown} value
 * @param {number | null} [fallback]
 * @returns {number | null}
 */
export function parsePositiveInt(value, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}
