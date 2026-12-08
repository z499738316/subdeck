/*
 * HTTP 服务监控响应断言（4.10.0，R-14）。
 *
 * 纯校验/求值模块，不 import db/网络/日志；保存校验与探测求值共用同一语法。
 * 安全边界（prep SEC-01/SEC-02/SEC-04/SEC-05）：
 * - JSON 路径只允许「点号键 + 数字下标」，键字符 A-Za-z0-9_-，≤16 段、总长 ≤256；
 * - 保存与运行期都显式拒绝 __proto__/constructor/prototype；只用 Object.hasOwn 读自有属性；
 * - 期望值只接受有限 JSON 标量；禁止 eval/new Function/模板/正则；
 * - 关键字为字面量，1–200 code points，不解释正则；
 * - 断言值只在管理端配置/详情出现；本模块不产生日志。
 */

export const MAX_BODY_BYTES = 256 * 1024;
export const MAX_KEYWORD_CHARS = 200;
export const MAX_JSON_PATH_CHARS = 256;
export const MAX_JSON_SEGMENTS = 16;
export const MAX_HEADER_NAME_CHARS = 64;
export const MAX_HEADER_VALUE_CHARS = 200;
export const MAX_ASSERTIONS_BYTES = 4096;
export const MIN_RESPONSE_THRESHOLD_MS = 100;
export const MAX_RESPONSE_THRESHOLD_MS = 60_000;

export const DANGEROUS_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);
const DANGEROUS = new Set(DANGEROUS_KEYS);
const KEY_PATTERN = /^[A-Za-z0-9_-]+$/;
const INDEX_PATTERN = /^\[(\d{1,4})\]$/;
// RFC 7230 token 字符；头名按此校验并统一小写比较。
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// eslint-disable-next-line no-control-regex -- 校验必须匹配控制字符
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function codePointLength(value) {
  return [...value].length;
}

/** 解析受限 JSON 路径：`$.a.b[0].c` 或无 `$.` 前缀；返回 { ok, segments }。 */
export function parseJsonPath(raw) {
  if (typeof raw !== 'string') return { ok: false, error: '路径不能为空' };
  const text = raw.trim();
  if (!text) return { ok: false, error: '路径不能为空' };
  if (text.length > MAX_JSON_PATH_CHARS) {
    return { ok: false, error: `路径最多 ${MAX_JSON_PATH_CHARS} 个字符` };
  }
  const body = text.startsWith('$.') ? text.slice(2) : text;
  if (!body || body.startsWith('.') || body.endsWith('.') || body.includes('..')) {
    return { ok: false, error: '路径只能包含键名和数字下标' };
  }
  const parts = body.split('.');
  const segments = [];
  for (const part of parts) {
    const match = /^([^[]*)((?:\[\d+\])*)$/.exec(part);
    if (!match) return { ok: false, error: '路径只能包含键名和数字下标' };
    const [, key, indexes] = match;
    if (key) {
      if (!KEY_PATTERN.test(key) || DANGEROUS.has(key)) {
        return { ok: false, error: '路径只能包含键名和数字下标' };
      }
      segments.push({ key });
    }
    if (indexes) {
      for (const chunk of indexes.match(/\[\d+\]/g) || []) {
        const indexMatch = INDEX_PATTERN.exec(chunk);
        if (!indexMatch) return { ok: false, error: '路径只能包含键名和数字下标' };
        segments.push({ index: Number(indexMatch[1]) });
      }
    }
    if (!key && !indexes) return { ok: false, error: '路径只能包含键名和数字下标' };
    if (segments.length > MAX_JSON_SEGMENTS) {
      return { ok: false, error: `路径最多 ${MAX_JSON_SEGMENTS} 段` };
    }
  }
  if (segments.length === 0) return { ok: false, error: '路径不能为空' };
  return { ok: true, segments };
}

/** 逐段只读自有属性；数组下标必须是非负整数且在范围内。 */
export function lookupJsonPath(root, segments) {
  let current = root;
  for (const segment of segments) {
    if (Object.prototype.hasOwnProperty.call(segment, 'index')) {
      if (!Array.isArray(current) || segment.index >= current.length) return { found: false };
      current = current[segment.index];
      continue;
    }
    const key = segment.key;
    if (DANGEROUS.has(key) || current === null || typeof current !== 'object') {
      return { found: false };
    }
    if (!Object.hasOwn(current, key)) return { found: false };
    current = current[key];
  }
  return { found: true, value: current };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isScalar(value) {
  if (value === null) return true;
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  return typeof value === 'number' && Number.isFinite(value);
}

function keywordError(value) {
  if (typeof value !== 'string') return '需要字符串';
  const length = codePointLength(value);
  if (length < 1 || length > MAX_KEYWORD_CHARS) return `需要 1–${MAX_KEYWORD_CHARS} 个字符`;
  return '';
}

function pathError(value) {
  const parsed = parseJsonPath(value);
  return parsed.ok ? '' : parsed.error;
}

function headerFieldErrors(header) {
  const errors = [];
  if (!isPlainObject(header)) return [{ path: 'body.assertions.header', message: '格式不正确' }];
  for (const key of Object.keys(header)) {
    if (key !== 'name' && key !== 'value') {
      errors.push({ path: 'body.assertions.header', message: '包含未知字段' });
    }
  }
  const name = header.name;
  if (
    typeof name !== 'string' ||
    name.length < 1 ||
    name.length > MAX_HEADER_NAME_CHARS ||
    !HEADER_NAME_PATTERN.test(name) ||
    DANGEROUS.has(name.toLowerCase())
  ) {
    errors.push({ path: 'body.assertions.header.name', message: '头名只能包含字母、数字和 -_' });
  }
  if (header.value !== undefined) {
    if (typeof header.value !== 'string' || header.value.length > MAX_HEADER_VALUE_CHARS) {
      errors.push({
        path: 'body.assertions.header.value',
        message: `值最多 ${MAX_HEADER_VALUE_CHARS} 个字符`,
      });
    }
  }
  return errors;
}

function jsonFieldErrors(json) {
  const errors = [];
  if (!isPlainObject(json)) return [{ path: 'body.assertions.json', message: '格式不正确' }];
  for (const key of Object.keys(json)) {
    if (!['path', 'mode', 'value'].includes(key)) {
      errors.push({ path: 'body.assertions.json', message: '包含未知字段' });
    }
  }
  const message = pathError(json.path);
  if (message) errors.push({ path: 'body.assertions.json.path', message });
  if (json.mode !== 'exists' && json.mode !== 'equals') {
    errors.push({ path: 'body.assertions.json.mode', message: '匹配方式只能是存在或等值' });
  }
  if (json.mode === 'equals' && !isScalar(json.value)) {
    errors.push({
      path: 'body.assertions.json.value',
      message: '期望值需为 JSON 字符串、数字、布尔或 null',
    });
  }
  if (json.mode === 'exists' && json.value !== undefined) {
    errors.push({ path: 'body.assertions.json.value', message: '存在判断不接受期望值' });
  }
  return errors;
}

function thresholdError(value, timeoutSeconds) {
  if (
    !Number.isInteger(value) ||
    value < MIN_RESPONSE_THRESHOLD_MS ||
    value > MAX_RESPONSE_THRESHOLD_MS
  ) {
    return `需为 ${MIN_RESPONSE_THRESHOLD_MS}–${MAX_RESPONSE_THRESHOLD_MS} 的整数`;
  }
  const limit = Number(timeoutSeconds) * 1000;
  if (Number.isFinite(limit) && limit > 0 && value >= limit) return `需小于超时 ${limit} ms`;
  return '';
}

/**
 * 校验并归一化断言配置。返回 { value, errors }；errors 的 path 以 `body.assertions` 开头。
 * 非 HTTP 类型忽略断言（返回空配置）；HEAD 不接受正文断言。
 */
export function validateAssertions(
  input,
  { type = 'http', method = 'GET', timeoutSeconds = 10 } = {},
) {
  if (type !== 'http' || input === undefined || input === null) return { value: {}, errors: [] };
  if (!isPlainObject(input)) {
    return { value: {}, errors: [{ path: 'body.assertions', message: '格式不正确' }] };
  }
  const errors = [];
  const value = {};
  const allowed = new Set(['bodyContains', 'bodyNotContains', 'json', 'header', 'maxResponseMs']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) errors.push({ path: 'body.assertions', message: '包含未知字段' });
  }
  const bodyMethod = String(method || 'GET').toUpperCase();
  for (const key of ['bodyContains', 'bodyNotContains']) {
    if (input[key] === undefined) continue;
    const message = keywordError(input[key]);
    if (message) errors.push({ path: `body.assertions.${key}`, message });
    else if (bodyMethod === 'HEAD') {
      errors.push({ path: 'body.assertions', message: 'HEAD 不支持正文断言' });
    } else value[key] = input[key];
  }
  if (input.header !== undefined) {
    const headerErrors = headerFieldErrors(input.header);
    if (headerErrors.length) errors.push(...headerErrors);
    else value.header = { name: input.header.name.toLowerCase(), value: input.header.value || '' };
  }
  if (input.json !== undefined) {
    const jsonErrors = jsonFieldErrors(input.json);
    if (jsonErrors.length) errors.push(...jsonErrors);
    else if (bodyMethod === 'HEAD') {
      errors.push({ path: 'body.assertions', message: 'HEAD 不支持正文断言' });
    } else {
      const json = { path: input.json.path.trim(), mode: input.json.mode };
      if (input.json.mode === 'equals') json.value = input.json.value;
      value.json = json;
    }
  }
  if (input.maxResponseMs !== undefined) {
    const message = thresholdError(input.maxResponseMs, timeoutSeconds);
    if (message) errors.push({ path: 'body.assertions.maxResponseMs', message });
    else value.maxResponseMs = input.maxResponseMs;
  }
  if (
    errors.length === 0 &&
    Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_ASSERTIONS_BYTES
  ) {
    errors.push({ path: 'body.assertions', message: '断言配置过长，请精简。' });
  }
  return { value: errors.length ? {} : value, errors };
}

/** 从 DB JSON 列读取断言配置；损坏/非对象按空配置处理。 */
export function parseAssertionsJson(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function assertionCountOf(assertions) {
  if (!isPlainObject(assertions)) return 0;
  let count = 0;
  if (typeof assertions.bodyContains === 'string') count += 1;
  if (typeof assertions.bodyNotContains === 'string') count += 1;
  if (isPlainObject(assertions.json)) count += 1;
  if (isPlainObject(assertions.header)) count += 1;
  if (Number.isInteger(assertions.maxResponseMs)) count += 1;
  return count;
}

export function hasBodyAssertions(assertions) {
  return Boolean(
    isPlainObject(assertions) &&
    (typeof assertions.bodyContains === 'string' ||
      typeof assertions.bodyNotContains === 'string' ||
      isPlainObject(assertions.json)),
  );
}

function responseHeaderValues(headers, name) {
  if (!headers || typeof headers !== 'object') return null;
  const key = String(name).toLowerCase();
  if (DANGEROUS.has(key) || !Object.hasOwn(headers, key)) return null;
  const raw = headers[key];
  return Array.isArray(raw) ? raw.map(String) : [String(raw)];
}

/** 响应头断言：头存在且（值留空或任一值包含指定文本）。 */
export function evaluateHeaderAssertion(assertions, headers) {
  const header = assertions?.header;
  if (!isPlainObject(header) || typeof header.name !== 'string') return { ok: true };
  const values = responseHeaderValues(headers, header.name);
  if (!values) return { ok: false, reason: 'header_missing' };
  if (!header.value) return { ok: true };
  return values.some((item) => item.includes(header.value))
    ? { ok: true }
    : { ok: false, reason: 'header_value_mismatch' };
}

/** 正文断言：包含 → 不包含 → JSON（固定顺序，第一个失败即返回）。 */
export function evaluateBodyAssertions(assertions, text) {
  if (typeof assertions?.bodyContains === 'string') {
    if (!text.includes(assertions.bodyContains)) return { ok: false, reason: 'keyword_missing' };
  }
  if (typeof assertions?.bodyNotContains === 'string') {
    if (text.includes(assertions.bodyNotContains)) return { ok: false, reason: 'keyword_present' };
  }
  const json = assertions?.json;
  if (!isPlainObject(json)) return { ok: true };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'json_invalid' };
  }
  const path = parseJsonPath(json.path);
  if (!path.ok) return { ok: false, reason: 'json_path_missing' };
  const found = lookupJsonPath(parsed, path.segments);
  if (!found.found) return { ok: false, reason: 'json_path_missing' };
  if (json.mode !== 'equals') return { ok: true };
  return found.value === json.value ? { ok: true } : { ok: false, reason: 'json_value_mismatch' };
}

/** 原因码 → 固定中文标签（仅管理端详情/心跳展示，不进入通知）。 */
export const FAILURE_REASON_LABELS = Object.freeze({
  keyword_missing: '关键字未匹配',
  keyword_present: '响应含排除关键字',
  json_invalid: '响应不是有效 JSON',
  json_path_missing: 'JSON 路径不存在',
  json_value_mismatch: 'JSON 值不匹配',
  header_missing: '响应头缺失',
  header_value_mismatch: '响应头值不匹配',
  body_too_large: '响应体超过 256 KiB',
  body_undecodable: '响应体无法解码',
});

export function failureReasonLabel(reason) {
  return FAILURE_REASON_LABELS[reason] || '';
}

/** 测试/日志辅助：判断字符串是否含控制字符（不用于断言值展示）。 */
export function hasControlChars(value) {
  return CONTROL_CHARS.test(String(value ?? ''));
}
