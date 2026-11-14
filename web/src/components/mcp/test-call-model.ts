import type { JsonSchemaLike, JsonSchemaProperty } from '@/lib/api-types';

/*
 * 工具试调用（2.5.0）纯模型：schema 能力判断、表单/JSON 参数、超时与错误归一化。
 * 所有错误文案固定中文，不展示上游 URL/host/Token。
 */

export type ParamMode = 'form' | 'json';
export type FormValue = string | boolean | undefined;
export type FormValues = Record<string, FormValue>;
export type FormErrors = Record<string, string>;

export type FieldType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';

export interface SchemaField {
  key: string;
  label: string;
  description: string;
  required: boolean;
  type: FieldType;
  enumValues?: unknown[];
}

export interface SchemaModel {
  mode: ParamMode;
  formSupported: boolean;
  fields: SchemaField[];
  template: Record<string, unknown>;
  jsonReason: string | null;
  additionalProperties: boolean;
}

const FORM_TYPES = new Set<FieldType>([
  'string',
  'number',
  'integer',
  'boolean',
  'array',
  'object',
]);
const MAX_FORM_PROPERTIES = 12;
const UNSUPPORTED_SCHEMA = '该工具的参数结构超出表单能力，请使用 JSON 模式填写。';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function orderedKeys(properties: Record<string, JsonSchemaProperty>): string[] {
  return Object.keys(properties);
}

function fieldType(property: JsonSchemaProperty): FieldType | null {
  const type = typeof property.type === 'string' ? property.type : '';
  return FORM_TYPES.has(type as FieldType) ? (type as FieldType) : null;
}

function templateValue(field: SchemaField): unknown {
  if (field.type === 'string') return '';
  if (field.type === 'number' || field.type === 'integer') return 0;
  if (field.type === 'boolean') return false;
  if (field.type === 'array') return [];
  if (field.type === 'object') return {};
  return null;
}

function buildTemplate(fields: SchemaField[]): Record<string, unknown> {
  const template: Record<string, unknown> = {};
  for (const field of fields) if (field.required) template[field.key] = templateValue(field);
  return template;
}

/** schema → 默认模式/表单字段/JSON 模板；无 schema 或结构复杂时回退 JSON。 */
export function analyzeSchema(schema?: JsonSchemaLike | null): SchemaModel {
  const empty: SchemaModel = {
    mode: 'json',
    formSupported: false,
    fields: [],
    template: {},
    jsonReason: '该工具未提供参数 schema；请用 JSON 手动填写参数对象。',
    additionalProperties: false,
  };
  if (!schema || typeof schema !== 'object') return empty;
  if (schema.type !== 'object') {
    return { ...empty, jsonReason: '该工具的参数 schema 不是对象，网关无法按契约调用。' };
  }
  const properties = isRecord(schema.properties)
    ? (schema.properties as Record<string, JsonSchemaProperty>)
    : {};
  const keys = orderedKeys(properties);
  if (keys.length > MAX_FORM_PROPERTIES) {
    return {
      ...empty,
      formSupported: true,
      jsonReason: `参数较多（${keys.length} 个），请使用 JSON 模式填写。`,
    };
  }
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const fields: SchemaField[] = [];
  for (const key of keys) {
    const property = properties[key] || {};
    if (
      property.oneOf ||
      property.anyOf ||
      property.allOf ||
      property.$ref ||
      !fieldType(property)
    ) {
      return { ...empty, jsonReason: UNSUPPORTED_SCHEMA };
    }
    fields.push({
      key,
      label: typeof property.title === 'string' && property.title ? property.title : key,
      description: typeof property.description === 'string' ? property.description : '',
      required: required.has(key),
      type: fieldType(property) as FieldType,
      enumValues: Array.isArray(property.enum) ? property.enum : undefined,
    });
  }
  return {
    mode: 'form',
    formSupported: true,
    fields,
    template: buildTemplate(fields),
    jsonReason: null,
    additionalProperties: schema.additionalProperties === true,
  };
}

/** 表单初始值：必填布尔项默认 false；其余留空/未设置。 */
export function initialFormValues(fields: SchemaField[]): FormValues {
  const values: FormValues = {};
  for (const field of fields) {
    if (field.type === 'boolean' && field.required) values[field.key] = false;
  }
  return values;
}

function enumRaw(field: SchemaField, text: string): unknown {
  const option = (field.enumValues || []).find((item) => String(item) === text);
  return option === undefined ? text : option;
}

export interface FormResult {
  args: Record<string, unknown>;
  errors: FormErrors;
}

function buildNumberArgument(
  field: SchemaField,
  text: string,
  args: Record<string, unknown>,
  errors: FormErrors,
) {
  if (!text) {
    if (field.required) errors[field.key] = '该字段为必填项';
    return;
  }
  const number = Number(text);
  if (!Number.isFinite(number)) {
    errors[field.key] = '请输入数字';
    return;
  }
  if (field.type === 'integer' && !Number.isInteger(number)) {
    errors[field.key] = '请输入整数';
    return;
  }
  args[field.key] = number;
}

function buildStructuredArgument(
  field: SchemaField,
  text: string,
  args: Record<string, unknown>,
  errors: FormErrors,
) {
  if (!text) {
    if (field.required) errors[field.key] = '该字段为必填项';
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    errors[field.key] = '请输入合法 JSON';
    return;
  }
  if (field.type === 'array' && !Array.isArray(parsed)) {
    errors[field.key] = '请输入合法 JSON 数组';
    return;
  }
  if (field.type === 'object' && !isRecord(parsed)) {
    errors[field.key] = '请输入合法 JSON 对象';
    return;
  }
  args[field.key] = parsed;
}

function buildTextArgument(
  field: SchemaField,
  text: string,
  args: Record<string, unknown>,
  errors: FormErrors,
) {
  if (!text) {
    if (field.required) errors[field.key] = field.enumValues ? '请选择一项' : '该字段为必填项';
    return;
  }
  args[field.key] = field.enumValues ? enumRaw(field, text) : text;
}

/** 表单值 → 参数对象；空的可选项不提交，必填校验失败时给出字段错误。 */
export function buildArguments(fields: SchemaField[], values: FormValues): FormResult {
  const args: Record<string, unknown> = {};
  const errors: FormErrors = {};
  for (const field of fields) {
    const value = values[field.key];
    if (field.type === 'boolean') {
      if (typeof value === 'boolean') args[field.key] = value;
      else if (field.required) errors[field.key] = '该字段为必填项';
      continue;
    }
    const text = typeof value === 'string' ? value.trim() : '';
    if (field.type === 'number' || field.type === 'integer') {
      buildNumberArgument(field, text, args, errors);
      continue;
    }
    if (field.type === 'array' || field.type === 'object') {
      buildStructuredArgument(field, text, args, errors);
      continue;
    }
    buildTextArgument(field, typeof value === 'string' ? value : '', args, errors);
  }
  return { args, errors };
}

/** 表单切 JSON：省略空的可选项；数组/对象只在合法时带入。 */
export function formToJsonText(fields: SchemaField[], values: FormValues): string {
  return JSON.stringify(buildArguments(fields, values).args, null, 2);
}

/** JSON 切表单：解析成功才切换；只回填表单可表达的字段。 */
export function jsonToFormValues(fields: SchemaField[], args: Record<string, unknown>): FormValues {
  const values: FormValues = {};
  for (const field of fields) {
    const value = args[field.key];
    if (value === undefined || value === null) continue;
    if (field.type === 'boolean') values[field.key] = value === true;
    else if (field.type === 'array' || field.type === 'object') {
      values[field.key] = JSON.stringify(value, null, 2);
    } else values[field.key] = String(value);
  }
  return values;
}

export interface JsonParseResult {
  args?: Record<string, unknown>;
  error?: string;
}

export function parseArgumentsJson(text: string): JsonParseResult {
  const trimmed = text.trim();
  if (!trimmed) return { args: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { error: '请输入合法 JSON' };
  }
  if (!isRecord(parsed)) {
    return { error: '参数必须是 JSON 对象（不能是数组或 null）。' };
  }
  return { args: parsed };
}

export function validateTimeout(seconds: number): string {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 300) return '超时必须是 1–300 秒';
  return '';
}
