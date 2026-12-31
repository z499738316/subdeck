/*
 * 工具入参强校验（Phase 1 批次 2，T7-03 / T7-04）：
 * - 参数按能力行 input_schema 校验：必须是普通对象、未知键拒绝、逐属性
 *   type/enum/minimum/maximum/maxLength/minLength/pattern；不做类型强转（"7" 不当整数）。
 * - 标量强类型：integer 必须是安全整数；string 禁控制字符与 / \ ? # % 与「..」。
 * - 填充路径参数后做形状复核：填充路径的静态段必须与能力行 path 一致、
 *   动态段非空；归一（动态段折叠为 :param）后不相等即 shape_mismatch。
 * 失败一律抛 ToolDispatchError(invalid_args | shape_mismatch)。
 */
import { ToolDispatchError } from './types.js';

type SchemaRecord = Record<string, unknown>;

const FORBIDDEN_CHARS_PATTERN = /[/\\?#%]/;

/** 是否含 C0 控制字符或 DEL（逐码点判断，不用正则字面量，规避 no-control-regex）。
 * 本体口径保持不变：既有写工具 / 只读工具字符串校验统一调用本函数（N1：不改本函数体）。 */
export function hasControlChars(value: string): boolean {
  for (const point of value) {
    const code = point.codePointAt(0) ?? 0;
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

/** N1（Phase 3 批 1）+ Phase 4 批 6：显式允许换行 LF 的字段路径清单（工具名 + 点分字段路径，恰四项）：
 * `definition.markdown` 与触发器 `promptTemplate` 放行 LF（0x0a），其余 C0 / DEL 仍拒；
 * 其他任何字段路径、任何其他工具（含 create_digest_trigger 与数组元素路径）仍走 `hasControlChars` 原口径。 */
export const ALLOW_LF_FIELD_PATHS: readonly string[] = Object.freeze([
  'create_output:body.definition.markdown',
  'update_output:body.definition.markdown',
  'create_trigger:body.promptTemplate',
  'update_trigger:body.promptTemplate',
]);

export function allowsLfAt(toolName: string, fieldPath: string): boolean {
  return ALLOW_LF_FIELD_PATHS.includes(`${toolName}:${fieldPath}`);
}

/** 仅用于显式允许清单字段：放行 LF（0x0a），其余 C0 与 DEL 仍拒。 */
export function hasControlCharsExceptLf(value: string): boolean {
  for (const point of value) {
    const code = point.codePointAt(0) ?? 0;
    if (code === 0x0a) continue;
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function invalidArgs(message: string): ToolDispatchError {
  return new ToolDispatchError('invalid_args', message);
}

export function isPlainArgs(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseInputSchema(json: string): SchemaRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new ToolDispatchError('not_dispatchable', '能力入参声明损坏');
  }
  if (!isPlainArgs(parsed)) throw new ToolDispatchError('not_dispatchable', '能力入参声明损坏');
  return parsed;
}

function invalidString(value: unknown, key: string): never {
  throw invalidArgs(`参数 ${key} 必须是不含路径分隔与控制字符的字符串`);
}

function checkStringScalar(value: string, key: string): void {
  if (hasControlChars(value) || FORBIDDEN_CHARS_PATTERN.test(value) || value.includes('..')) {
    invalidString(value, key);
  }
}

export function checkInteger(schema: SchemaRecord, value: unknown, key: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || !Number.isInteger(value)) {
    throw invalidArgs(`参数 ${key} 必须是整数`);
  }
  const minimum = schema.minimum;
  const maximum = schema.maximum;
  if (typeof minimum === 'number' && value < minimum) {
    throw invalidArgs(`参数 ${key} 不能小于 ${minimum}`);
  }
  if (typeof maximum === 'number' && value > maximum) {
    throw invalidArgs(`参数 ${key} 不能大于 ${maximum}`);
  }
  return value;
}

function checkString(schema: SchemaRecord, value: unknown, key: string): string {
  if (typeof value !== 'string') throw invalidArgs(`参数 ${key} 必须是字符串`);
  checkStringScalar(value, key);
  const minLength = schema.minLength;
  const maxLength = schema.maxLength;
  if (typeof minLength === 'number' && value.length < minLength) {
    throw invalidArgs(`参数 ${key} 长度不足`);
  }
  if (typeof maxLength === 'number' && value.length > maxLength) {
    throw invalidArgs(`参数 ${key} 超出长度上限`);
  }
  const pattern = schema.pattern;
  if (typeof pattern === 'string' && !new RegExp(pattern).test(value)) {
    throw invalidArgs(`参数 ${key} 不符合限定字符集`);
  }
  return value;
}

export function checkEnum(schema: SchemaRecord, value: unknown, key: string): unknown {
  const values = Array.isArray(schema.enum) ? schema.enum : [];
  if (!values.some((item) => item === value)) {
    throw invalidArgs(`参数 ${key} 不在可选值范围内`);
  }
  return value;
}

export function checkProperty(schema: SchemaRecord, value: unknown, key: string): unknown {
  const type = schema.type;
  if (Array.isArray(schema.enum)) return checkEnum(schema, value, key);
  if (type === 'integer') return checkInteger(schema, value, key);
  if (type === 'string') return checkString(schema, value, key);
  throw invalidArgs(`参数 ${key} 的声明类型不受支持`);
}

/**
 * 校验并归一参数：只保留 schema.properties 声明的键（未知键拒绝），
 * required 缺失同样拒绝。返回值即后续执行器可用的参数对象。
 */
export function validateArgs(schema: SchemaRecord, args: unknown): Record<string, unknown> {
  if (!isPlainArgs(args)) throw invalidArgs('参数必须是对象');
  const properties = isPlainArgs(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required) {
    if (!(key in args)) throw invalidArgs(`缺少必填参数 ${key}`);
  }
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(args)) {
    const propertySchema = properties[key];
    if (!isPlainArgs(propertySchema)) throw invalidArgs(`未知参数 ${key}`);
    normalized[key] = checkProperty(propertySchema, args[key], key);
  }
  return normalized;
}

function splitSegments(path: string): string[] {
  return path.split('/').filter((segment) => segment.length > 0);
}

function filledPath(path: string, args: Record<string, unknown>): string {
  return path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (whole, name: string) => {
    const value = args[name];
    return value === undefined ? whole : String(value);
  });
}

/** 归一：动态段位置折叠为统一的 :param 占位。 */
function normalizeShape(segments: readonly string[], dynamic: readonly boolean[]): string {
  return segments.map((segment, index) => (dynamic[index] ? ':param' : segment)).join('/');
}

/**
 * 填充后形状复核：静态段必须逐字相等、动态段必须非空；
 * 归一后的形状与能力行 path 的归一形状相等，否则 shape_mismatch（路径注入）。
 */
export function assertPathShape(path: string, args: Record<string, unknown>): void {
  const declared = splitSegments(path);
  const dynamic = declared.map((segment) => segment.startsWith(':'));
  const filled = splitSegments(filledPath(path, args));
  if (filled.length !== declared.length) {
    throw new ToolDispatchError('shape_mismatch', '参数填充后路径形状不一致');
  }
  for (let index = 0; index < declared.length; index += 1) {
    if (dynamic[index]) {
      if (filled[index].length === 0 || filled[index].startsWith(':')) {
        throw new ToolDispatchError('shape_mismatch', '路径参数为空');
      }
      continue;
    }
    if (filled[index] !== declared[index]) {
      throw new ToolDispatchError('shape_mismatch', '参数填充后路径形状不一致');
    }
  }
  if (normalizeShape(filled, dynamic) !== normalizeShape(declared, dynamic)) {
    throw new ToolDispatchError('shape_mismatch', '参数填充后路径形状不一致');
  }
}
