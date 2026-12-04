/*
 * 错误 details 白名单（B1 + B3b）：只有登记过的 code 才允许携带 details，
 * 且每个 code 的字段/长度/元素数量都固定清洗，绝不透传任意对象。
 */
import { sanitizeText } from './text.js';

export function normalizeDetails(code, details) {
  if (code === 'unknown_query_parameter') {
    const parameter = sanitizeText(details?.parameter, 128);
    return parameter ? { parameter } : null;
  }
  if (code === 'invalid_expression') {
    const index = Number(details?.index);
    const length = Number(details?.length);
    return {
      index: Number.isFinite(index) && index >= 0 ? Math.min(Math.floor(index), 1_000_000_000) : 0,
      length:
        Number.isFinite(length) && length >= 1 ? Math.min(Math.floor(length), 1_000_000_000) : 1,
    };
  }
  if (code === 'links_not_prepared') {
    // B3b：只允许有界、脱敏的订阅标识数组（ID/显示名），不放过 token/URL/快照。
    if (!Array.isArray(details?.missing)) return null;
    const missing = details.missing
      .slice(0, 100)
      .map((item) => sanitizeText(item, 128))
      .filter(Boolean);
    return missing.length ? { missing } : null;
  }
  return null;
}
