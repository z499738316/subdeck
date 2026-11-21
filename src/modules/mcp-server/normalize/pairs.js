/*
 * env/headers 键值对归一化（S4-18 自 src/mcp.js 的 normalizePairs 原样移出，
 * 按原顺序分段满足新函数 ≤60 行）。
 *
 * 语义冻结（R1）：raw undefined 整体沿用 existing；每项 value 为
 * undefined/null/'' 时按比较键继承旧秘密；仅 remove === true 跳过该项；
 * headers 比较键 toLowerCase、输出键保留本次写法；env 严格大小写敏感；
 * 数量上限按 source 原长度先报错，随后逐项按原顺序累积 errors/errorDetails，
 * 禁止先收集后统一排序。
 *
 * 接线：MCP_VALUE_MAX 由根门面以冻结 deps 注入，本文件不 import 根门面。
 */

// 返回 source 数组；raw 非法时已写入错误并返回 undefined（调用方返回空 value）。
// max 检查紧随 source 判定之后（base 位置不变）。
function readPairSource(raw, existing, { label, max, errors, errorDetails }) {
  let source;
  if (raw === undefined) {
    source = existing.map((item) => ({ key: item.key, value: item.value }));
  } else if (Array.isArray(raw)) {
    source = raw;
  } else if (raw && typeof raw === 'object') {
    source = Object.entries(raw).map(([key, value]) => ({ key, value }));
  } else {
    errors.push(`${label}格式不正确`);
    errorDetails.push({ field: label, message: `${label}格式不正确` });
    return;
  }
  if (source.length > max) {
    errors.push(`${label}最多支持 ${max} 对`);
    errorDetails.push({ field: label, message: `${label}最多支持 ${max} 对` });
  }
  return source;
}

// 返回 { key, compareKey }；remove/格式/键名错误返回 undefined。
// seen.add(compareKey) 仍发生在键名重复检查之后、值处理之前（base 时机不变）。
function resolvePairKey(
  item,
  index,
  field,
  { label, keyRe, caseInsensitive, seen, errors, errorDetails },
) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    errors.push(`${label}第 ${index + 1} 项格式不正确`);
    errorDetails.push({ field, index, message: '格式不正确' });
    return;
  }
  if (item.remove === true) return;
  const key = String(item.key ?? '').trim();
  if (!key) {
    errors.push(`${label}第 ${index + 1} 项的键名不能为空`);
    errorDetails.push({ field: `${field}.key`, index, message: '键名不能为空' });
    return;
  }
  if (!keyRe.test(key)) {
    errors.push(`${label}键名「${key}」格式不合法`);
    errorDetails.push({ field: `${field}.key`, index, message: '键名格式不合法' });
    return;
  }
  const compareKey = caseInsensitive ? key.toLowerCase() : key;
  if (seen.has(compareKey)) {
    errors.push(`${label}键名「${key}」重复`);
    errorDetails.push({ field: `${field}.key`, index, message: '键名重复' });
    return;
  }
  seen.add(compareKey);
  return { key, compareKey };
}

// 返回归一化后的字符串值（可为 ''）；值错误返回 undefined（不 push 进 pairs）。
// 空值先查 existingMap，再做类型转换/类型错误/长度检查（base 顺序不变）。
function resolvePairValue(
  item,
  key,
  compareKey,
  index,
  field,
  { label, existingMap, valueMax, errors, errorDetails },
) {
  let value;
  if (item.value === undefined || item.value === null || item.value === '') {
    if (existingMap.has(compareKey)) value = existingMap.get(compareKey);
    else {
      errors.push(`${label}键名「${key}」的值不能为空`);
      errorDetails.push({ field: `${field}.value`, index, message: '值不能为空' });
      return;
    }
  } else if (typeof item.value === 'string') {
    value = item.value;
  } else if (typeof item.value === 'number' || typeof item.value === 'boolean') {
    value = String(item.value);
  } else {
    errors.push(`${label}键名「${key}」的值必须是字符串`);
    errorDetails.push({ field: `${field}.value`, index, message: '值必须是字符串' });
    return;
  }
  if (value.length > valueMax) {
    errors.push(`${label}键名「${key}」的值不能超过 ${valueMax} 个字符`);
    errorDetails.push({
      field: `${field}.value`,
      index,
      message: `值不能超过 ${valueMax} 个字符`,
    });
    return;
  }
  return value;
}

export function normalizePairs(
  deps,
  raw,
  { label, max, keyRe, existing = [], caseInsensitive = false },
) {
  const { MCP_VALUE_MAX } = deps;
  const errors = [];
  const errorDetails = [];
  const source = readPairSource(raw, existing, { label, max, errors, errorDetails });
  if (!source) return { errors, errorDetails, value: [] };
  const existingMap = new Map();
  for (const item of existing) {
    existingMap.set(caseInsensitive ? item.key.toLowerCase() : item.key, item.value);
  }
  const seen = new Set();
  const pairs = [];
  source.forEach((item, index) => {
    const field = `${label}[${index}]`;
    const keyResult = resolvePairKey(item, index, field, {
      label,
      keyRe,
      caseInsensitive,
      seen,
      errors,
      errorDetails,
    });
    if (!keyResult) return;
    const { key, compareKey } = keyResult;
    const value = resolvePairValue(item, key, compareKey, index, field, {
      label,
      existingMap,
      valueMax: MCP_VALUE_MAX,
      errors,
      errorDetails,
    });
    if (value === undefined) return;
    pairs.push({ key, value });
  });
  return { errors, errorDetails, value: pairs };
}
