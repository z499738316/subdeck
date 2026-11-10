import { z } from 'zod';
import {
  AI_MODEL_TYPE_VALUES,
  BILLING_UNIT_VALUES,
  BUDGET_COST_MAX,
  BUDGET_TOKEN_MAX,
  DESCRIPTION_MAX,
  ENDPOINT_MAX,
  ENDPOINT_PATH_MAX,
  ENDPOINT_TYPE_MAX,
  EXPRESSION_MAX,
  KEY_MAX_LENGTH,
  MODEL_NAME_MAX,
  MULTIPLIER_MAX,
  NAME_MAX,
  PRICE_MAX,
  UNIT_SIZE_MAX,
  parseTypeConfigText,
} from './constants';
import {
  validateCapabilities,
  validateEndpoints,
  validateKeyState,
  validatePricing,
  validateTtsConfig,
} from './validation';

export interface KeyIssue {
  path: string;
  message: string;
}

const endpointPathSchema = z
  .string()
  .trim()
  .min(1, '端点路径不能为空')
  .max(ENDPOINT_PATH_MAX, `端点路径不能超过 ${ENDPOINT_PATH_MAX} 个字符`)
  .superRefine((value, ctx) => {
    if (value.startsWith('//')) {
      ctx.addIssue({ code: 'custom', message: '端点路径不能以 // 开头' });
      return;
    }
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) {
      ctx.addIssue({ code: 'custom', message: '端点路径不能包含协议' });
      return;
    }
    if (/[\p{Cc}\s]/u.test(value)) {
      ctx.addIssue({ code: 'custom', message: '端点路径不能包含空白或控制字符' });
      return;
    }
    if (value.includes('?') || value.includes('#')) {
      ctx.addIssue({ code: 'custom', message: '端点路径不能包含查询串或锚点' });
      return;
    }
    if (value.includes('\\')) {
      ctx.addIssue({ code: 'custom', message: '端点路径不能包含反斜杠' });
      return;
    }
    if (value.split('/').some((segment) => segment === '..')) {
      ctx.addIssue({ code: 'custom', message: '端点路径不能包含 ..' });
    }
  });

const endpointTypeSchema = z
  .string()
  .trim()
  .min(1, '端点类型不能为空')
  .max(ENDPOINT_TYPE_MAX, `端点类型不能超过 ${ENDPOINT_TYPE_MAX} 个字符`)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/,
    '端点类型只能包含字母、数字、点、下划线、冒号与连字符',
  )
  .refine(
    (value) => value.toLowerCase() !== 'volc-tts',
    '端点类型 volc-tts 已停用；TTS 统一使用 audio-speech，并用 typeConfig.provider 选择供应商',
  );

const endpointSchema = z.object({
  type: endpointTypeSchema,
  path: endpointPathSchema,
  method: z.enum(['POST', 'GET']),
});

const keySchema = z
  .string()
  .max(KEY_MAX_LENGTH, `API Key 不能超过 ${KEY_MAX_LENGTH} 个字符`)
  .refine((value) => !/\s/.test(value), 'API Key 不能包含空白字符');

function baseUrlError(value: string): string | null {
  const raw = value.trim();
  if (!raw) return '接口地址不能为空';
  if (raw.length > 2048) return '接口地址不能超过 2048 个字符';
  const withScheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw) ? raw : `https://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return '接口地址不是合法的 URL';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return '接口地址只支持 http/https';
  }
  if (parsed.username || parsed.password) return '接口地址不能包含账号密码';
  if (!parsed.hostname) return '接口地址缺少域名';
  return null;
}

const baseUrlSchema = z
  .string()
  .trim()
  .min(1, '接口地址不能为空')
  .superRefine((value, ctx) => {
    const error = baseUrlError(value);
    if (error) ctx.addIssue({ code: 'custom', message: error });
  });

function decimalTextSchema(label: string, max: number, decimals: number, message?: string) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) return;
    const number = Number(text);
    if (!Number.isFinite(number)) {
      ctx.addIssue({ code: 'custom', message: message ?? `${label}必须是数字` });
      return;
    }
    if (number < 0) {
      ctx.addIssue({ code: 'custom', message: `${label}不能为负数` });
      return;
    }
    if (number > max) {
      ctx.addIssue({ code: 'custom', message: `${label}不能超过 ${max}` });
      return;
    }
    const fraction = text.includes('.') ? (text.split('.')[1] ?? '') : '';
    if (fraction.replace(/0+$/, '').length > decimals) {
      ctx.addIssue({ code: 'custom', message: `${label}最多 ${decimals} 位小数` });
    }
  });
}

function integerTextSchema(label: string, max: number) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) return;
    const number = Number(text);
    if (!Number.isInteger(number)) {
      ctx.addIssue({ code: 'custom', message: `${label}必须是整数` });
      return;
    }
    if (number < 0) {
      ctx.addIssue({ code: 'custom', message: `${label}不能为负数` });
      return;
    }
    if (number > max) {
      ctx.addIssue({ code: 'custom', message: `${label}不能超过 ${max}` });
    }
  });
}

const typeConfigTextSchema = z
  .string()
  .max(20_000, '类型专属配置不能超过 20,000 个字符')
  .superRefine((value, ctx) => {
    const parsed = parseTypeConfigText(value);
    if (!parsed.ok) {
      ctx.addIssue({ code: 'custom', message: parsed.error });
    }
  });

export const aiModelFormSchema = z
  .object({
    name: z.string().trim().min(1, '名称不能为空').max(NAME_MAX, `名称不能超过 ${NAME_MAX} 个字符`),
    description: z.string().max(DESCRIPTION_MAX, `描述不能超过 ${DESCRIPTION_MAX} 个字符`),
    enabled: z.boolean(),
    modelType: z.enum(AI_MODEL_TYPE_VALUES),
    capabilities: z.array(
      z.enum([
        'text',
        'vision',
        'audio_in',
        'video_in',
        'audio_out',
        'image_out',
        'video_out',
        'tool_call',
        'json',
        'stream',
        'reasoning',
        'search',
        'voice_clone',
      ]),
    ),
    endpoints: z
      .array(endpointSchema)
      .min(1, '请至少添加一个端点')
      .max(ENDPOINT_MAX, `最多只能配置 ${ENDPOINT_MAX} 个端点`),
    baseUrl: baseUrlSchema,
    model: z
      .string()
      .trim()
      .min(1, '模型名称不能为空')
      .max(MODEL_NAME_MAX, `模型名称不能超过 ${MODEL_NAME_MAX} 个字符`)
      .refine((value) => !/\p{Cc}/u.test(value), '模型名称不能包含换行或控制字符'),
    auth: z.enum(['auto', 'none']),
    allowPrivate: z.boolean(),
    thinkingPolicy: z.enum(['auto', 'always', 'never']),
    apiKey: keySchema,
    clearKey: z.boolean(),
    typeConfigText: typeConfigTextSchema,
    pricingMode: z.enum(['usage', 'per_request', 'per_unit', 'expression']),
    pricingExpression: z.string().max(EXPRESSION_MAX, `表达式不能超过 ${EXPRESSION_MAX} 个字符`),
    pricingInput: decimalTextSchema('输入价格', PRICE_MAX, 6),
    pricingOutput: decimalTextSchema('输出价格', PRICE_MAX, 6),
    pricingCacheWrite: decimalTextSchema('缓存写入价格', PRICE_MAX, 6),
    pricingCacheRead: decimalTextSchema('缓存读取价格', PRICE_MAX, 6),
    pricingRequest: decimalTextSchema('每次请求价格', PRICE_MAX, 6),
    pricingMultiplier: decimalTextSchema('倍率', MULTIPLIER_MAX, 4),
    pricingUnit: z.enum(BILLING_UNIT_VALUES),
    pricingUnitSize: integerTextSchema('单位数量', UNIT_SIZE_MAX),
    pricingUnitPrice: decimalTextSchema('单位价格', PRICE_MAX, 6),
    pricingConfigured: z.boolean(),
  })
  .superRefine((values, ctx) => {
    validateCapabilities(values, ctx);
    validateEndpoints(values, ctx);
    validateTtsConfig(values, ctx);
    validatePricing(values, ctx);
    validateKeyState(values, ctx);
  });

export type AiModelFormValues = z.infer<typeof aiModelFormSchema>;

const CONNECTION_FIELDS = new Set([
  'modelType',
  'capabilities',
  'endpoints',
  'baseUrl',
  'model',
  'auth',
  'allowPrivate',
  'thinkingPolicy',
  'apiKey',
  'clearKey',
  'typeConfigText',
]);

/** 测试连接只校验上游连接字段，计费错误不阻止测试（与后端一致）。 */
export function validateConnectionFields(values: AiModelFormValues, hasKey: boolean): KeyIssue[] {
  const result = aiModelFormSchema.safeParse(values);
  const issues: KeyIssue[] = [];
  if (!result.success) {
    for (const issue of result.error.issues) {
      const path = String(issue.path[0] ?? '');
      if (CONNECTION_FIELDS.has(path)) {
        issues.push({ path: issue.path.map(String).join('.'), message: issue.message });
      }
    }
  }
  issues.push(...validateKeyRequirement(values, hasKey));
  return issues;
}

export function validateKeyRequirement(values: AiModelFormValues, hasKey: boolean): KeyIssue[] {
  if (values.auth === 'none') return [];
  if (values.clearKey) {
    return [{ path: 'clearKey', message: '清除 API Key 前请先选择「上游不需要鉴权」' }];
  }
  if (!hasKey && !values.apiKey.trim()) {
    return [{ path: 'apiKey', message: '请填写 API Key，或选择「上游不需要鉴权」' }];
  }
  return [];
}

export interface BudgetFormValues {
  enabled: boolean;
  dailyTokens: string;
  monthlyTokens: string;
  dailyCost: string;
  monthlyCost: string;
  softPercent: string;
  hardAction: 'reject' | 'warn';
}

export type BudgetErrors = Partial<Record<keyof BudgetFormValues, string>>;

export function validateBudgetForm(values: BudgetFormValues): BudgetErrors {
  const errors: BudgetErrors = {};
  const tokenKeys: (keyof BudgetFormValues)[] = ['dailyTokens', 'monthlyTokens'];
  for (const key of tokenKeys) {
    const text = String(values[key] ?? '').trim();
    if (!text) continue;
    const number = Number(text);
    if (!Number.isInteger(number) || number < 0 || number > BUDGET_TOKEN_MAX) {
      errors[key] = `Token 限额必须是 0–${BUDGET_TOKEN_MAX} 的整数`;
    }
  }
  const costKeys: (keyof BudgetFormValues)[] = ['dailyCost', 'monthlyCost'];
  for (const key of costKeys) {
    const text = String(values[key] ?? '').trim();
    if (!text) continue;
    const number = Number(text);
    const fraction = text.includes('.') ? (text.split('.')[1] ?? '') : '';
    if (!Number.isFinite(number) || number < 0 || number > BUDGET_COST_MAX) {
      errors[key] = `费用限额必须是 0–${BUDGET_COST_MAX} 的数字`;
    } else if (fraction.replace(/0+$/, '').length > 6) {
      errors[key] = '费用限额最多 6 位小数';
    }
  }
  const softText = String(values.softPercent ?? '').trim();
  if (softText) {
    const soft = Number(softText);
    if (!Number.isInteger(soft) || soft < 50 || soft > 95) {
      errors.softPercent = '软阈值必须是 50–95 的整数';
    }
  }
  if (values.hardAction !== 'reject' && values.hardAction !== 'warn') {
    errors.hardAction = '硬限额动作必须是 reject 或 warn';
  }
  return errors;
}
