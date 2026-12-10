/**
 * 普通对象判定（跨域单副本，S6-Opt-5 D1）。
 * 只接受非 null、非数组的 object；调用方需要接受数组时自行判定。
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
