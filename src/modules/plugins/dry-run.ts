/*
 * 试运行请求校验与 ruleType 推导（冻结契约 §4.4.1）。
 * 只接收 {content, contentType?, format?}；非法组合 422；content 超 256 KiB 413。
 */
import { HttpError } from '../../infra/errors.js';
import {
  PLUGIN_DRY_RUN_INPUT_MAX_BYTES,
  PLUGIN_FORMATS,
  PLUGIN_CONTENT_TYPES,
  utf8Bytes,
} from './types.js';
import type { PluginContentType, PluginFormat, PluginInput, PluginRuleType } from './types.js';
import { throwPluginValidation } from './validation.js';
import type { PluginFieldError } from './validation.js';

const FORMAT_TO_RULE_TYPE: Record<PluginFormat, PluginRuleType> = {
  'proxy-list': 'proxy',
  'proxy-sing-box': 'proxy',
  'proxy-adguard': 'proxy',
  'replacerule-legado': 'replacerule',
  'tocrule-legado': 'tocrule',
};

const FORMAT_CONTENT_TYPES: Record<PluginFormat, ReadonlyArray<PluginContentType>> = {
  'proxy-list': ['text/plain', 'text/yaml'],
  'proxy-sing-box': ['application/json'],
  'proxy-adguard': ['text/plain'],
  'replacerule-legado': ['application/json'],
  'tocrule-legado': ['application/json'],
};

const FORMAT_DEFAULTS: Record<PluginFormat, PluginContentType> = {
  'proxy-list': 'text/plain',
  'proxy-sing-box': 'application/json',
  'proxy-adguard': 'text/plain',
  'replacerule-legado': 'application/json',
  'tocrule-legado': 'application/json',
};

export function ruleTypeForFormat(format: PluginFormat): PluginRuleType {
  return FORMAT_TO_RULE_TYPE[format];
}

export function contentTypesForFormat(format: PluginFormat): ReadonlyArray<PluginContentType> {
  return FORMAT_CONTENT_TYPES[format];
}

export function defaultContentTypeForFormat(format: PluginFormat): PluginContentType {
  return FORMAT_DEFAULTS[format];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function parseFormat(value: unknown, errors: PluginFieldError[]): PluginFormat | undefined {
  if (value === undefined) return 'proxy-list';
  if (typeof value !== 'string' || !(PLUGIN_FORMATS as readonly string[]).includes(value)) {
    errors.push({ path: 'body.format', message: '输出格式取值无效' });
    return undefined;
  }
  return value as PluginFormat;
}

function parseContentType(
  value: unknown,
  format: PluginFormat,
  errors: PluginFieldError[],
): PluginContentType | undefined {
  if (value === undefined) return FORMAT_DEFAULTS[format];
  if (typeof value !== 'string' || !(PLUGIN_CONTENT_TYPES as readonly string[]).includes(value)) {
    errors.push({ path: 'body.contentType', message: '内容类型取值无效' });
    return undefined;
  }
  if (!FORMAT_CONTENT_TYPES[format].includes(value as PluginContentType)) {
    errors.push({ path: 'body.contentType', message: '内容类型与输出格式不匹配' });
    return undefined;
  }
  return value as PluginContentType;
}

function validateDryRunKeys(body: Record<string, unknown>, errors: PluginFieldError[]): void {
  const allowed = new Set(['content', 'contentType', 'format']);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) errors.push({ path: `body.${key}`, message: '不支持的字段' });
  }
}

/** 校验并返回插件输入（4 键）；content 超 256 KiB 抛 413。 */
export function validateDryRunBody(body: unknown): { input: PluginInput; contentBytes: number } {
  if (!isPlainObject(body)) throwPluginValidation([{ path: 'body', message: '请求体必须是对象' }]);
  const errors: PluginFieldError[] = [];
  validateDryRunKeys(body, errors);
  if (body.content === undefined) {
    errors.push({ path: 'body.content', message: '缺少必填字段' });
  } else if (typeof body.content !== 'string') {
    errors.push({ path: 'body.content', message: '样例内容类型不正确' });
  }
  const format = parseFormat(body.format, errors);
  const contentType = format ? parseContentType(body.contentType, format, errors) : undefined;
  if (errors.length > 0) throwPluginValidation(errors);
  const content = body.content as string;
  const contentBytes = utf8Bytes(content);
  if (contentBytes > PLUGIN_DRY_RUN_INPUT_MAX_BYTES) {
    throw new HttpError(413, '样例内容超过 256 KiB 上限', { code: 'payload_too_large' });
  }
  const input: PluginInput = {
    content,
    contentType: contentType as PluginContentType,
    ruleType: ruleTypeForFormat(format as PluginFormat),
    format: format as PluginFormat,
  };
  return { input, contentBytes };
}
