/*
 * Query 解析（B1-AC-08）：
 * - 使用 null-prototype，绝不抛错（find-my-way 内抛错会崩进程）；
 * - 标量重复键取首值；重复值/非法百分号/超限放在不可枚举 symbol 元数据上；
 * - 参数数 ≤100、键长 ≤128、值长 ≤4096；非法编码由 onRequest 统一 400 invalid_query。
 */
export const QUERY_META = Symbol('subdeck.queryMeta');
export const MAX_QUERY_PARAMS = 100;
export const MAX_QUERY_KEY_LENGTH = 128;
export const MAX_QUERY_VALUE_LENGTH = 4096;
// 与 JSON body 同口径：null-prototype 已避免原型污染，仍显式拒绝危险键。
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function decodePart(value) {
  return decodeURIComponent(String(value).replace(/\+/g, ' '));
}

export function parseQuery(source) {
  const result = Object.create(null);
  const meta = { repeated: Object.create(null), invalid: [] };
  try {
    const parts = String(source ?? '').split('&');
    let accepted = 0;
    for (const part of parts) {
      if (!part) continue;
      if (accepted >= MAX_QUERY_PARAMS) {
        meta.invalid.push({ parameter: '', reason: 'count' });
        break;
      }
      const eq = part.indexOf('=');
      const rawKey = eq < 0 ? part : part.slice(0, eq);
      const rawValue = eq < 0 ? '' : part.slice(eq + 1);
      let key;
      let value;
      try {
        key = decodePart(rawKey);
        value = decodePart(rawValue);
      } catch {
        meta.invalid.push({ parameter: safeRaw(rawKey), reason: 'encoding' });
        continue;
      }
      if (key.length > MAX_QUERY_KEY_LENGTH || value.length > MAX_QUERY_VALUE_LENGTH) {
        meta.invalid.push({ parameter: key.slice(0, MAX_QUERY_KEY_LENGTH), reason: 'length' });
        continue;
      }
      if (FORBIDDEN_KEYS.has(key)) {
        meta.invalid.push({ parameter: key, reason: 'forbidden' });
        continue;
      }
      accepted += 1;
      if (!meta.repeated[key]) meta.repeated[key] = [];
      meta.repeated[key].push(value);
      if (!(key in result)) result[key] = value;
    }
  } catch {
    meta.invalid.push({ parameter: '', reason: 'parse' });
  }
  Object.defineProperty(result, QUERY_META, { value: meta, enumerable: false });
  return result;
}

function safeRaw(value) {
  return String(value).slice(0, MAX_QUERY_KEY_LENGTH);
}
