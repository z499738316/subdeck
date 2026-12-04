/*
 * Query 语义（B1-AC-08），在 preValidation 阶段执行：
 * - 空 body 兜底为 {}（各解析器/无 body 的差异在这里统一）；
 * - 路由声明 querystring schema 时：array 参数收集重复键为有序数组；
 *   boolean 只接受小写 true/false；未知参数 422 unknown_query_parameter；
 * - 例外逐条路由 config.allowUnknownQuery === true；无 schema 路由不做未知参数拒绝。
 */
import { createApiError } from './errors.js';
import { QUERY_META } from './query-parser.js';

function isEmptyBody(request) {
  const body = request.body;
  if (body === undefined) return true;
  return body === '';
}

function booleanParamError(key) {
  return createApiError(422, 'validation_failed', '布尔参数只接受 true 或 false', {
    fieldErrors: [{ path: `query.${key}`, message: '只接受 true 或 false' }],
  });
}

function unknownParamError(key) {
  return createApiError(422, 'unknown_query_parameter', '包含未知的查询参数', {
    fieldErrors: [{ path: `query.${key}`, message: '未知的查询参数' }],
    details: { parameter: key },
  });
}

function applyDeclaredValue(query, meta, key, property) {
  if (!Object.hasOwn(query, key)) return;
  const value = query[key];
  if (property?.type === 'array') {
    const repeated = meta?.repeated?.[key];
    query[key] = Array.isArray(repeated) && repeated.length > 0 ? [...repeated] : [value];
    return;
  }
  if (property?.type === 'boolean') {
    if (value === 'true') query[key] = true;
    else if (value === 'false') query[key] = false;
    else throw booleanParamError(key);
    return;
  }
  // B3a：声明 integer/number 的 query 在 AJV(coerceTypes:false) 之前做严格转换；
  // 非法字面量保持字符串，由 schema 校验返回 422，不静默回落。
  if (typeof value === 'string' && property?.type === 'integer') {
    if (/^-?\d+$/.test(value)) {
      const parsed = Number(value);
      if (Number.isSafeInteger(parsed)) query[key] = parsed;
    }
    return;
  }
  if (typeof value === 'string' && property?.type === 'number') {
    if (/^-?(?:\d+)(?:\.\d+)?$/.test(value)) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) query[key] = parsed;
    }
  }
}

function assertKnownParams(query, properties, config) {
  if (config?.allowUnknownQuery === true) return;
  for (const key of Object.keys(query)) {
    if (!Object.hasOwn(properties, key)) throw unknownParamError(key);
  }
}

/** 例外路由若 schema 写了 additionalProperties:false，仍需让未知参数通过校验。 */
function dropUnknownWhenAllowed(query, schema, config) {
  if (config?.allowUnknownQuery !== true || schema.additionalProperties !== false) return;
  const properties = schema.properties || {};
  for (const key of Object.keys(query)) {
    if (!Object.hasOwn(properties, key)) delete query[key];
  }
}

export function applyQuerySemantics(request) {
  const schema = request.routeOptions?.schema?.querystring;
  if (!schema || typeof schema !== 'object') return;
  const query = request.query;
  if (!query || typeof query !== 'object') return;
  const meta = query[QUERY_META];
  const properties =
    schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  for (const [key, property] of Object.entries(properties)) {
    applyDeclaredValue(query, meta, key, property);
  }
  const config = request.routeOptions?.config;
  assertKnownParams(query, properties, config);
  dropUnknownWhenAllowed(query, schema, config);
}

export function registerQuerySemantics(app) {
  app.addHook('preValidation', async (request) => {
    if (isEmptyBody(request)) request.body = {};
    applyQuerySemantics(request);
  });
}
