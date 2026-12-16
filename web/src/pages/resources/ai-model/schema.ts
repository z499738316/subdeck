import { z } from 'zod';
import {
  AI_MODEL_TYPES,
  BUDGET_COST_MAX,
  BUDGET_TOKEN_MAX,
  DESCRIPTION_MAX,
  NAME_MAX,
} from './constants';
import { modelRowsSchema } from './schema-models';
import { AI_THINKING_POLICY_VALUES } from './thinking-policy';
import { ttsBaseUrlRule, ttsValidationIssues } from './tts-config';
import { validateModelRows } from './validation';

export interface KeyIssue {
  path: string;
  message: string;
}

function baseUrlFormatError(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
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
  .superRefine((value, ctx) => {
    const error = baseUrlFormatError(value);
    if (error) ctx.addIssue({ code: 'custom', message: error });
  });

const ttsConfigFormSchema = z.object({
  provider: z.string().optional(),
  defaultVoice: z.string().optional(),
  format: z.string().optional(),
  sampleRate: z.string().optional(),
  authMode: z.string().optional(),
  resourceId: z.string().optional(),
  protocol: z.string().optional(),
  cluster: z.string().optional(),
  apiVersion: z.string().optional(),
});

/** 表单值（P1a 1a）：连接 + 模型行 + TTS 资源级配置；密钥在独立有序列表中即时保存。 */
export const aiModelFormSchema = z
  .object({
    name: z.string().trim().min(1, '名称不能为空').max(NAME_MAX, `名称不能超过 ${NAME_MAX} 个字符`),
    description: z.string().max(DESCRIPTION_MAX, `描述不能超过 ${DESCRIPTION_MAX} 个字符`),
    enabled: z.boolean(),
    modelType: z.enum(AI_MODEL_TYPES),
    /** 资源级旧 protocol（只用于空端点 chat 的默认端点推导，不单独展示）。 */
    protocol: z.enum(['anthropic', 'openai']).optional(),
    baseUrl: baseUrlSchema,
    models: modelRowsSchema,
    auth: z.enum(['auto', 'none']),
    thinkingPolicy: z.enum(AI_THINKING_POLICY_VALUES),
    /** TTS 资源级配置：仅 hasTtsRows 时参与校验/提交；非 TTS 忽略。 */
    tts: ttsConfigFormSchema.optional(),
  })
  .superRefine((values, ctx) => {
    const baseRule = ttsBaseUrlRule(values);
    if (!String(values.baseUrl ?? '').trim() && baseRule.required) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseUrl'],
        message: baseRule.emptyError || '接口地址不能为空',
      });
    }
    validateModelRows(values, ctx);
    for (const issue of ttsValidationIssues(values)) {
      ctx.addIssue({ code: 'custom', path: ['tts', issue.field], message: issue.message });
    }
  });

export type AiModelFormValues = z.infer<typeof aiModelFormSchema>;

export {
  emptyModelRow,
  emptyRowPricing,
  endpointNameSchema,
  endpointPathSchema,
  endpointTypeSchema,
  endpointValueSchema,
  mappingValueSchema,
  modelRowSchema,
  modelRowsSchema,
  rowPricingSchema,
} from './schema-models';
export type { AiModelRowValues, AiRowPricingValues } from './schema-models';

const CONNECTION_FIELDS = new Set(['modelType', 'baseUrl', 'auth']);

const ROW_CONNECTION_FIELDS = new Set(['model', 'type', 'endpoints']);

/**
 * 测试连接只校验上游连接字段 + 指定行的模型字段；映射/计费/预算错误不阻止测试。
 * 密钥可用性由密钥列表/卡片按钮前置判断，不在表单校验内。
 */
export function validateConnectionFields(values: AiModelFormValues, modelIndex = 0): KeyIssue[] {
  const result = aiModelFormSchema.safeParse(values);
  const issues: KeyIssue[] = [];
  if (!result.success) {
    for (const issue of result.error.issues) {
      const head = String(issue.path[0] ?? '');
      const path = issue.path.map(String).join('.');
      if (CONNECTION_FIELDS.has(head)) {
        issues.push({ path, message: issue.message });
        continue;
      }
      if (
        head === 'models' &&
        Number(issue.path[1]) === modelIndex &&
        ROW_CONNECTION_FIELDS.has(String(issue.path[2] ?? ''))
      ) {
        issues.push({ path, message: issue.message });
      }
    }
  }
  return issues;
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
