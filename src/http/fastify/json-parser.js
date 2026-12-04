/*
 * JSON body 解析（B1-AC-08）：
 * - 空 body → {}（不因缺内容类型 415）；
 * - 非法 JSON → 400 invalid_json；
 * - 解析后限制深度/节点数并递归拒绝 __proto__/constructor/prototype（422 validation_failed）；
 * - 注册野卡 parser 兜底：空 body 不报 415，非空非 JSON 由 onRequest 媒体类型 guard 先拒绝。
 */
import { createApiError } from './errors.js';

export const JSON_CONTENT_TYPE = 'application/json';
export const MAX_JSON_DEPTH = 32;
export const MAX_JSON_NODES = 10_000;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function forbiddenBodyError() {
  return createApiError(422, 'validation_failed', '请求体包含不允许的字段', {
    fieldErrors: [{ path: 'body', message: '请求体包含不允许的字段' }],
  });
}

function nestedTooDeepError() {
  return createApiError(422, 'validation_failed', '请求体层级过深', {
    fieldErrors: [{ path: 'body', message: '请求体层级过深' }],
  });
}

/** 迭代遍历，避免深嵌套递归爆栈；发现危险键/超限立即抛 422。 */
export function assertSafeJson(value) {
  if (value === null || typeof value !== 'object') return;
  const stack = [{ value, depth: 0 }];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (current.depth > MAX_JSON_DEPTH) throw nestedTooDeepError();
    nodes += 1;
    if (nodes > MAX_JSON_NODES) throw forbiddenBodyError();
    const entries = Array.isArray(current.value)
      ? current.value.map((item) => [null, item])
      : Object.entries(current.value);
    for (const [key, child] of entries) {
      if (key !== null && FORBIDDEN_KEYS.has(key)) throw forbiddenBodyError();
      if (child !== null && typeof child === 'object') {
        stack.push({ value: child, depth: current.depth + 1 });
      }
    }
  }
}

export function parseJsonBody(text) {
  const source = String(text || '').trim();
  if (!source) return {};
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw createApiError(400, 'invalid_json', '请求体不是合法 JSON');
  }
  assertSafeJson(parsed);
  return parsed;
}

export function registerJsonParser(app) {
  app.removeContentTypeParser(JSON_CONTENT_TYPE);
  app.addContentTypeParser(JSON_CONTENT_TYPE, { parseAs: 'string' }, (request, body, done) => {
    try {
      done(null, parseJsonBody(body));
    } catch (error) {
      done(error);
    }
  });
  // 野卡兜底：空 body 允许（{} 由 preValidation 补齐）；非空类型由媒体类型 guard 先行 415。
  app.addContentTypeParser('*', { parseAs: 'string' }, (request, body, done) => {
    done(null, String(body ?? ''));
  });
}
