/*
 * 插件 manifest / 安装包校验（冻结契约 §4.2）。
 * - 所有错误走 422 validation_failed + 精确 fieldErrors；
 * - 长度按字符/字节明确计算；未知字段拒绝；
 * - 不产生任何 DB/文件/子进程副作用。
 */
import { HttpError } from '../../infra/errors.js';
import {
  PLUGIN_API_VERSION,
  PLUGIN_DESCRIPTION_MAX,
  PLUGIN_ENTRY,
  PLUGIN_HOOK,
  PLUGIN_ID_PATTERN,
  PLUGIN_MANIFEST_KEYS,
  PLUGIN_MANIFEST_MAX_BYTES,
  PLUGIN_NAME_MAX,
  PLUGIN_SOURCE_MAX_BYTES,
  PLUGIN_VERSION_MAX,
  PLUGIN_VERSION_PATTERN,
  hasLoneSurrogate,
  utf8Bytes,
} from './types.js';
import type { PluginManifest, PluginPackageValidation } from './types.js';

export interface PluginFieldError {
  path: string;
  message: string;
}

// eslint-disable-next-line no-control-regex -- 有意拒绝名称/描述中的 C0/DEL/C1 控制字符
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const MANIFEST_KEY_SET = new Set<string>(PLUGIN_MANIFEST_KEYS);

function addError(errors: PluginFieldError[], path: string, message: string): void {
  if (errors.length < 20) errors.push({ path, message });
}

export function throwPluginValidation(errors: PluginFieldError[]): never {
  throw new HttpError(422, '插件参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: errors.length ? errors.slice(0, 20) : [{ path: 'body', message: '请求体无效' }],
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateId(value: unknown, errors: PluginFieldError[]): void {
  if (value === undefined) return addError(errors, 'body.manifest.id', '缺少必填字段');
  if (typeof value !== 'string') return addError(errors, 'body.manifest.id', '插件 ID 类型不正确');
  if (!PLUGIN_ID_PATTERN.test(value)) {
    addError(errors, 'body.manifest.id', '插件 ID 需为 2–40 位小写字母/数字/连字符');
  }
}

function validateTextValue(
  value: unknown,
  path: string,
  max: number,
  label: string,
  errors: PluginFieldError[],
): void {
  if (value === undefined) return addError(errors, path, '缺少必填字段');
  if (typeof value !== 'string') return addError(errors, path, `${label}类型不正确`);
  const length = [...value].length;
  if (length < 1 || length > max) {
    return addError(errors, path, `${label}需为 1–${max} 个字符`);
  }
  if (CONTROL_CHARACTERS.test(value)) addError(errors, path, `${label}不能包含控制字符或换行`);
}

function validateVersion(value: unknown, errors: PluginFieldError[]): void {
  if (value === undefined) return addError(errors, 'body.manifest.version', '缺少必填字段');
  if (typeof value !== 'string') {
    return addError(errors, 'body.manifest.version', '版本类型不正确');
  }
  if (
    value.length < 1 ||
    value.length > PLUGIN_VERSION_MAX ||
    !PLUGIN_VERSION_PATTERN.test(value)
  ) {
    addError(errors, 'body.manifest.version', '版本需为 x.y.z 数字格式且不超过 20 字符');
  }
}

function validateFixedFields(manifest: Record<string, unknown>, errors: PluginFieldError[]): void {
  if (manifest.apiVersion === undefined) {
    addError(errors, 'body.manifest.apiVersion', '缺少必填字段');
  } else if (!Number.isInteger(manifest.apiVersion) || manifest.apiVersion !== PLUGIN_API_VERSION) {
    addError(errors, 'body.manifest.apiVersion', '接口版本只支持整数 1');
  }
  if (manifest.entry === undefined) {
    addError(errors, 'body.manifest.entry', '缺少必填字段');
  } else if (manifest.entry !== PLUGIN_ENTRY) {
    addError(errors, 'body.manifest.entry', '入口文件固定为 index.mjs');
  }
  if (manifest.hook === undefined) {
    addError(errors, 'body.manifest.hook', '缺少必填字段');
  } else if (manifest.hook !== PLUGIN_HOOK) {
    addError(errors, 'body.manifest.hook', '扩展点固定为 rules.output.transform');
  }
}

function validateManifest(manifest: unknown, errors: PluginFieldError[]): PluginManifest | null {
  const before = errors.length;
  if (!isPlainObject(manifest)) {
    addError(errors, 'body.manifest', '清单必须是对象');
    return null;
  }
  for (const key of Object.keys(manifest)) {
    if (!MANIFEST_KEY_SET.has(key)) addError(errors, `body.manifest.${key}`, '不支持的字段');
  }
  validateId(manifest.id, errors);
  validateTextValue(manifest.name, 'body.manifest.name', PLUGIN_NAME_MAX, '名称', errors);
  validateVersion(manifest.version, errors);
  validateFixedFields(manifest, errors);
  validateTextValue(
    manifest.description,
    'body.manifest.description',
    PLUGIN_DESCRIPTION_MAX,
    '描述',
    errors,
  );
  if (errors.length !== before) return null;
  return {
    id: manifest.id as string,
    name: manifest.name as string,
    version: manifest.version as string,
    apiVersion: 1,
    entry: 'index.mjs',
    description: manifest.description as string,
    hook: 'rules.output.transform',
  };
}

function manifestTooLarge(manifest: Record<string, unknown>): boolean {
  try {
    return utf8Bytes(JSON.stringify(manifest)) > PLUGIN_MANIFEST_MAX_BYTES;
  } catch {
    return true;
  }
}

function validateSource(
  source: unknown,
  errors: PluginFieldError[],
): PluginPackageValidation['source'] | null {
  if (source === undefined) {
    addError(errors, 'body.source', '缺少必填字段');
    return null;
  }
  if (typeof source !== 'string') {
    addError(errors, 'body.source', '源码类型不正确');
    return null;
  }
  if (source.trim().length === 0) {
    addError(errors, 'body.source', '源码不能为空');
    return null;
  }
  if (hasLoneSurrogate(source)) {
    addError(errors, 'body.source', '源码包含无效字符');
    return null;
  }
  if (utf8Bytes(source) > PLUGIN_SOURCE_MAX_BYTES) {
    addError(errors, 'body.source', '源码超过 256 KiB 上限');
    return null;
  }
  return source;
}

function validateTopLevel(body: Record<string, unknown>, errors: PluginFieldError[]): void {
  const allowed = new Set(['manifest', 'source', 'acknowledgeRisk']);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) addError(errors, `body.${key}`, '不支持的字段');
  }
  if (body.acknowledgeRisk !== true) {
    addError(errors, 'body.acknowledgeRisk', '请先勾选风险确认');
  }
}

function validateManifestField(body: Record<string, unknown>, errors: PluginFieldError[]) {
  if (!('manifest' in body) || body.manifest === undefined) {
    addError(errors, 'body.manifest', '缺少必填字段');
    return null;
  }
  if (!isPlainObject(body.manifest)) {
    addError(errors, 'body.manifest', '清单必须是对象');
    return null;
  }
  if (manifestTooLarge(body.manifest)) {
    addError(errors, 'body.manifest', '清单超过 16 KiB 上限');
    return null;
  }
  return body.manifest;
}

export interface ValidatePackageOptions {
  mode: 'install' | 'update';
  pathId?: string;
}

export function validatePluginPackage(
  body: unknown,
  { mode, pathId }: ValidatePackageOptions,
): PluginPackageValidation {
  if (!isPlainObject(body)) {
    throwPluginValidation([{ path: 'body', message: '请求体必须是对象' }]);
  }
  const errors: PluginFieldError[] = [];
  validateTopLevel(body, errors);
  const manifestObject = validateManifestField(body, errors);
  const manifest = manifestObject ? validateManifest(manifestObject, errors) : null;
  if (mode === 'update' && pathId && manifest && manifest.id !== pathId) {
    addError(errors, 'body.manifest.id', '插件 ID 不可修改');
  }
  const source = validateSource(body.source, errors);
  if (errors.length > 0 || !manifest || !source) throwPluginValidation(errors);
  return { manifest, source, sourceBytes: utf8Bytes(source) };
}
