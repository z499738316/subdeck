/* L2 manifest 字段校验：zod 结构校验 + 语义/安全规则（权限、pattern、configSchema、UI/菜单、基础元信息）。 */
import { z } from 'zod';
import { fieldError } from './errors.js';
import type { FieldError } from './errors.js';
import { CONFIG_FIELD_TYPES, HOST_API_VERSION, PLUGIN_TYPES } from './types.js';
import type { ConfigField, ConfigFieldOption, PluginManifest } from './types.js';
import {
  isSafeConfigPattern,
  configPatternMatches,
  ALLOWED_CONFIG_KEYS,
  CONFIG_KEY_PATTERN,
  CONTROL_PATTERN,
  ID_PATTERN,
  VERSION_PATTERN,
} from './manifest-common.js';
import { parseCompatAndMeta } from './manifest-semver.js';
import { parsePermissions } from './manifest-network.js';

export const ALLOWED_TOP = new Set([
  'apiVersion',
  'id',
  'name',
  'version',
  'type',
  'entry',
  'description',
  'compatibility',
  'permissions',
  'ui',
  'menu',
  'dataVersion',
  'configSchema',
  'configReload',
]);
export type Dict = Record<string, unknown>;

export function isObject(value: unknown): value is Dict {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function textOk(value: unknown, min: number, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length >= min &&
    value.length <= max &&
    !CONTROL_PATTERN.test(value)
  );
}

export function unknownKeys(
  value: Dict,
  allowed: Set<string>,
  prefix: string,
  errors: FieldError[],
) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) errors.push(fieldError(`${prefix}.${key}`, '不支持的字段'));
  }
}

function addIssues(prefix: string, issues: readonly z.core.$ZodIssue[], errors: FieldError[]) {
  for (const issue of issues) {
    const path = issue.path.length ? `${prefix}.${issue.path.join('.')}` : prefix;
    errors.push(fieldError(path, issue.message));
  }
}

function rejectUnknown(
  value: Record<string, unknown>,
  allowed: Set<string>,
  message: string,
  ctx: z.RefinementCtx,
) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      ctx.addIssue({ code: 'custom', path: message === '不支持的字段' ? [key] : [], message });
    }
  }
}

function textField(min: number, max: number, message: string) {
  return z
    .string({ error: message })
    .min(min, message)
    .max(max, message)
    .refine((value) => !CONTROL_PATTERN.test(value), { message });
}

const optionSchema = z
  .object({
    value: z.string({ error: '选项格式无效' }).max(200, '选项格式无效'),
    label: textField(1, 60, '选项格式无效'),
  })
  .passthrough()
  .superRefine((value, ctx) => {
    if (Object.keys(value).some((key) => key !== 'value' && key !== 'label')) {
      ctx.addIssue({ code: 'custom', path: [], message: '选项格式无效' });
    }
  });

const configFieldSchema = z
  .object(
    {
      key: z.string({ error: '配置键格式无效' }).regex(CONFIG_KEY_PATTERN, '配置键格式无效'),
      label: textField(1, 60, 'label 需为 1–60 字符'),
      type: z.enum(CONFIG_FIELD_TYPES, { error: '配置类型不支持' }),
      required: z.boolean({ error: 'required 必须是布尔值' }).optional(),
      placeholder: z.string({ error: 'placeholder 必须是字符串' }).optional(),
      help: z.string({ error: 'help 必须是字符串' }).max(200, 'help 最长 200 字符').optional(),
      pattern: z
        .string({ error: 'pattern 必须是字符串' })
        .superRefine((value, ctx) => {
          if (!isSafeConfigPattern(value)) {
            ctx.addIssue({ code: 'custom', message: 'pattern 不是安全可用的正则' });
          }
        })
        .optional(),
      min: z
        .number({ error: 'min 必须是有限数值' })
        .refine((value) => Number.isFinite(value), 'min 必须是有限数值')
        .optional(),
      max: z
        .number({ error: 'max 必须是有限数值' })
        .refine((value) => Number.isFinite(value), 'max 必须是有限数值')
        .optional(),
      options: z
        .array(optionSchema, { error: 'select 必须提供 1–100 个选项' })
        .min(1, 'select 必须提供 1–100 个选项')
        .max(100, 'select 必须提供 1–100 个选项')
        .optional(),
      default: z.unknown().optional(),
    },
    { error: '配置项必须是对象' },
  )
  .passthrough()
  .superRefine((value, ctx) => {
    rejectUnknown(value, ALLOWED_CONFIG_KEYS, '不支持的字段', ctx);
    const type = CONFIG_FIELD_TYPES.includes(value.type as never)
      ? (value.type as ConfigField['type'])
      : 'string';
    if (typeof value.min === 'number' && typeof value.max === 'number' && value.min > value.max) {
      ctx.addIssue({ code: 'custom', path: ['min'], message: 'min 不能大于 max' });
    }
    if (type === 'select' && value.options === undefined) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'select 必须提供 options' });
    }
    checkDefaultRule(value, type, ctx);
  });

function checkDefaultRule(value: Dict, type: ConfigField['type'], ctx: z.RefinementCtx) {
  if (value.default === undefined) return;
  const def = value.default;
  const issue = (message: string) => ctx.addIssue({ code: 'custom', path: ['default'], message });
  if (type === 'password') return issue('密码字段不允许设置默认值');
  if (type === 'number') {
    if (typeof def !== 'number' || !Number.isFinite(def)) issue('默认值必须是有限数值');
  } else if (type === 'boolean') {
    if (typeof def !== 'boolean') issue('默认值必须是布尔值');
  } else if (type === 'list') {
    if (!Array.isArray(def) || def.length > 100 || def.some((item) => !textOk(item, 0, 200))) {
      issue('默认值必须是字符串数组');
    }
  } else if (type === 'select') {
    const options = Array.isArray(value.options) ? value.options : [];
    const valid = options.some(
      (item) => isObject(item) && typeof item.value === 'string' && item.value === def,
    );
    if (typeof def !== 'string' || !valid) issue('默认值不在选项中');
  } else if (typeof def !== 'string' || def.length > 4096) {
    issue('默认值必须是字符串');
  }
}

const configSchemaSchema = z
  .array(configFieldSchema, { error: 'configSchema 必须是最多 50 项的数组' })
  .max(50, 'configSchema 必须是最多 50 项的数组')
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      if (!isObject(item)) return;
      const key = typeof item.key === 'string' ? item.key : '';
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', path: [index, 'key'], message: '配置键重复' });
      }
      seen.add(key);
    });
  });

function buildConfigField(raw: Dict): ConfigField {
  const options = Array.isArray(raw.options)
    ? (raw.options as unknown[]).filter(isObject).map((item): ConfigFieldOption => ({
        value: String(item.value),
        label: String(item.label),
      }))
    : undefined;
  const field: ConfigField = {
    key: String(raw.key || ''),
    label: String(raw.label || ''),
    type: CONFIG_FIELD_TYPES.includes(raw.type as never)
      ? (raw.type as ConfigField['type'])
      : 'string',
    ...(raw.required === true ? { required: true } : {}),
    ...(raw.help !== undefined ? { help: String(raw.help) } : {}),
    ...(raw.placeholder !== undefined ? { placeholder: String(raw.placeholder) } : {}),
    ...(raw.pattern !== undefined ? { pattern: String(raw.pattern) } : {}),
    ...(raw.min !== undefined ? { min: Number(raw.min) } : {}),
    ...(raw.max !== undefined ? { max: Number(raw.max) } : {}),
    ...(options ? { options } : {}),
  };
  if (raw.default !== undefined) field.default = raw.default;
  return field;
}

export function parseConfigSchema(raw: unknown, errors: FieldError[]): ConfigField[] {
  if (raw === undefined) return [];
  const result = configSchemaSchema.safeParse(raw);
  if (!result.success) {
    addIssues('manifest.configSchema', result.error.issues, errors);
    return [];
  }
  return result.data.map((item) => buildConfigField(item as Dict));
}

const uiSchema = z
  .object(
    {
      entry: z
        .string({ error: 'ui.entry 必须是 ui/ 下的 .html 相对路径' })
        .max(100, 'ui.entry 必须是 ui/ 下的 .html 相对路径')
        .refine(
          (value) =>
            value.startsWith('ui/') &&
            value.endsWith('.html') &&
            !value.includes('..') &&
            !value.includes('\\') &&
            !CONTROL_PATTERN.test(value),
          'ui.entry 必须是 ui/ 下的 .html 相对路径',
        ),
    },
    { error: 'ui 只允许 entry 字段' },
  )
  .passthrough()
  .superRefine((value, ctx) => {
    for (const key of Object.keys(value)) {
      if (key !== 'entry') {
        ctx.addIssue({ code: 'custom', path: [], message: 'ui 只允许 entry 字段' });
      }
    }
  });

function menuSchema(id: string) {
  return z
    .object(
      {
        label: textField(1, 20, 'menu.label 需为 1–20 字符'),
        icon: textField(1, 32, 'menu.icon 格式无效').optional(),
        path: z
          .string({ error: 'menu.path 只能是 /plugins/<id>' })
          .refine((value) => value === `/plugins/${id}`, 'menu.path 只能是 /plugins/<id>')
          .optional(),
      },
      { error: 'menu 必须是对象' },
    )
    .passthrough()
    .superRefine((value, ctx) => {
      rejectUnknown(value, new Set(['label', 'icon', 'path']), '不支持的字段', ctx);
    });
}

export function parseUiAndMenu(raw: Dict, id: string, errors: FieldError[]) {
  let ui: PluginManifest['ui'];
  let menu: PluginManifest['menu'];
  if (raw.ui !== undefined) {
    if (!isObject(raw.ui)) {
      errors.push(fieldError('manifest.ui', 'ui 只允许 entry 字段'));
    } else {
      const result = uiSchema.safeParse(raw.ui);
      if (!result.success) addIssues('manifest.ui', result.error.issues, errors);
      else ui = { entry: String(result.data.entry) };
    }
  }
  if (raw.menu !== undefined) {
    if (!ui) {
      errors.push(fieldError('manifest.menu', '声明 menu 时必须同时声明 ui'));
    } else if (!isObject(raw.menu)) {
      errors.push(fieldError('manifest.menu', 'menu 必须是对象'));
    } else {
      const result = menuSchema(id).safeParse(raw.menu);
      if (!result.success) {
        addIssues('manifest.menu', result.error.issues, errors);
      } else {
        menu = {
          label: String(result.data.label),
          ...(typeof result.data.icon === 'string' ? { icon: result.data.icon } : {}),
          ...(typeof result.data.path === 'string' ? { path: result.data.path } : {}),
        };
      }
    }
  }
  return { ui, menu };
}

const basicsSchema = z
  .object(
    {
      apiVersion: z.literal(HOST_API_VERSION, { error: 'apiVersion 必须为 host.v1' }),
      id: z
        .string({ error: 'id 需符合 ^[a-z][a-z0-9-]{0,38}[a-z0-9]$' })
        .regex(ID_PATTERN, 'id 需符合 ^[a-z][a-z0-9-]{0,38}[a-z0-9]$'),
      name: textField(1, 60, 'name 需为 1–60 字符'),
      version: z
        .string({ error: 'version 需为 x.y.z' })
        .refine((value) => VERSION_PATTERN.test(value) && value.length <= 20, 'version 需为 x.y.z'),
      type: z.enum(PLUGIN_TYPES, { error: 'type 需为 connector/ai-adapter/utility' }),
      entry: z
        .string({ error: 'entry 必须是插件根内 .js/.mjs 相对路径' })
        .refine(
          (value) =>
            value.length > 0 &&
            value.length <= 200 &&
            !value.startsWith('/') &&
            !value.includes('..') &&
            !value.includes('\\') &&
            !CONTROL_PATTERN.test(value) &&
            /\.(?:js|mjs)$/.test(value),
          'entry 必须是插件根内 .js/.mjs 相对路径',
        ),
      description: z
        .string({ error: 'description 最长 200 字符纯文本' })
        .refine(
          (value) => value === '' || (value.length <= 200 && !CONTROL_PATTERN.test(value)),
          'description 最长 200 字符纯文本',
        )
        .optional(),
    },
    { error: 'plugin.json 必须是对象' },
  )
  .passthrough();

export function parseBasics(raw: Dict, errors: FieldError[]) {
  const result = basicsSchema.safeParse(raw);
  if (!result.success) addIssues('manifest', result.error.issues, errors);
}

export { parseCompatAndMeta, parsePermissions, isSafeConfigPattern, configPatternMatches };
