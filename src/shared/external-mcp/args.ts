/*
 * 外部 MCP 参数封闭限额与受控子集 schema 递归校验（Phase 4 批 7 / F9，§4.5 / R-15 / Q-04）：
 * - 顶层必须普通对象；任意深度拒绝原型污染键；JSON UTF-8 ≤16,384 字节；嵌套深度 ≤4（根=1）；
 *   对象总键数 ≤64；顶层键 ≤32；数组长度 ≤64；单字符串 ≤4,000 码点；数值须有限；
 * - 受控子集 schema 递归校验 required / 未知键 / 类型 / enum / min-max / minItems/maxItems /
 *   minLength/maxLength（受控子集外关键字在清洗时丢弃）；顶层另调用既有 validateToolArguments。
 */
import {
  EXTERNAL_ARGS_MAX_ARRAY,
  EXTERNAL_ARGS_MAX_BYTES,
  EXTERNAL_ARGS_MAX_DEPTH,
  EXTERNAL_ARGS_MAX_KEYS,
  EXTERNAL_ARGS_MAX_STRING,
  EXTERNAL_ARGS_MAX_TOP_KEYS,
} from './constants.js';
import { codePointLength, isProtoKey } from './text.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface ShapeState {
  keys: number;
  error: string | null;
}

function checkShapeNode(value: unknown, level: number, state: ShapeState): void {
  if (state.error !== null) return;
  if (typeof value === 'string') {
    if (codePointLength(value) > EXTERNAL_ARGS_MAX_STRING) state.error = '字符串参数过长';
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) state.error = '数值参数必须有限';
    return;
  }
  if (level > EXTERNAL_ARGS_MAX_DEPTH) {
    state.error = '参数嵌套过深';
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > EXTERNAL_ARGS_MAX_ARRAY) state.error = '数组参数过长';
    for (const item of value) checkShapeNode(item, level + 1, state);
    return;
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (isProtoKey(key)) {
        state.error = '参数包含非法键';
        return;
      }
      state.keys += 1;
      if (state.keys > EXTERNAL_ARGS_MAX_KEYS) {
        state.error = '参数键数过多';
        return;
      }
      checkShapeNode(value[key], level + 1, state);
      if (state.error !== null) return;
    }
  }
}

/** 封闭限额形状检查（不含 schema）；返回错误类别文案或 null（文案不进入模型）。 */
export function validateExternalArgsShape(args: unknown): string | null {
  if (!isPlainObject(args)) return '参数必须是对象';
  const topKeys = Object.keys(args);
  if (topKeys.length > EXTERNAL_ARGS_MAX_TOP_KEYS) return '顶层参数过多';
  const state: ShapeState = { keys: 0, error: null };
  checkShapeNode(args, 1, state);
  if (state.error !== null) return state.error;
  let serialized: string;
  try {
    serialized = JSON.stringify(args) ?? '';
  } catch {
    return '参数无法序列化';
  }
  if (new TextEncoder().encode(serialized).length > EXTERNAL_ARGS_MAX_BYTES) {
    return '参数体积过大';
  }
  return null;
}

function typeMatches(type: unknown, value: unknown): boolean {
  if (type === undefined) return true;
  if (type === 'string') return typeof value === 'string';
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'object') return isPlainObject(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'null') return value === null;
  return false;
}

function checkNumericBounds(schema: Record<string, unknown>, value: number): boolean {
  if (typeof schema.minimum === 'number' && value < schema.minimum) return false;
  if (typeof schema.maximum === 'number' && value > schema.maximum) return false;
  return true;
}

function validateValueBySchema(schema: unknown, value: unknown, path: string): string | null {
  if (!isPlainObject(schema)) return null;
  if (!typeMatches(schema.type, value)) return `参数 ${path} 类型不符`;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value))
    return `参数 ${path} 不在允许范围`;
  if (typeof value === 'number' && !checkNumericBounds(schema, value)) {
    return `参数 ${path} 超出数值范围`;
  }
  if (typeof value === 'string') {
    const length = codePointLength(value);
    if (typeof schema.minLength === 'number' && length < schema.minLength) {
      return `参数 ${path} 过短`;
    }
    if (typeof schema.maxLength === 'number' && length > schema.maxLength) {
      return `参数 ${path} 过长`;
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      return `参数 ${path} 项数不足`;
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      return `参数 ${path} 项数过多`;
    }
    if (schema.items !== undefined) {
      for (let index = 0; index < value.length; index += 1) {
        const error = validateValueBySchema(schema.items, value[index], `${path}[${index}]`);
        if (error !== null) return error;
      }
    }
    return null;
  }
  if (isPlainObject(value)) {
    const properties = isPlainObject(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required)
      ? schema.required.filter((key): key is string => typeof key === 'string')
      : [];
    for (const key of required) {
      if (value[key] === undefined || value[key] === null) return `缺少必填参数 ${key}`;
    }
    for (const key of Object.keys(value)) {
      if (isProtoKey(key)) return '参数包含非法键';
      if (!Object.hasOwn(properties, key)) {
        if (schema.additionalProperties === false || Object.keys(properties).length > 0) {
          return `未知参数 ${key}`;
        }
      }
      const childSchema = properties[key];
      if (childSchema !== undefined && value[key] !== undefined && value[key] !== null) {
        const error = validateValueBySchema(childSchema, value[key], key);
        if (error !== null) return error;
      }
    }
  }
  return null;
}

/** 受控子集 schema 递归校验（顶层 required/unknown/type/enum/min-max 另由服务层复用 validateToolArguments）。 */
export function validateExternalArgsBySchema(schema: unknown, args: unknown): string | null {
  if (!isPlainObject(schema) || !isPlainObject(args)) return null;
  return validateValueBySchema(schema, args, '');
}
