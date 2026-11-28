import { z } from 'zod';
import { AI_ENDPOINT_MAX, defaultEndpointValuesForType } from '@/lib/ai-endpoints';
import {
  AI_MODEL_MAX,
  AI_MODEL_TYPES,
  AI_PRICING_MODES,
  aiDefaultBillingUnit,
  AI_UNIT_DEFAULT_SIZE,
  type AiBillingUnit,
} from '@/lib/ai-models';
import { validateMappingName } from '@/lib/ai-model-mappings';
import { emptyRowBudget, type RowBudgetValues } from '@/lib/ai-model-budget';
import {
  BILLING_UNIT_VALUES,
  ENDPOINT_NAME_MAX,
  ENDPOINT_PATH_MAX,
  ENDPOINT_TYPE_MAX,
  EXPRESSION_MAX,
  MODEL_NAME_MAX,
  MULTIPLIER_MAX,
  PRICE_MAX,
  UNIT_SIZE_MAX,
} from './constants';

/** 控制字符（含换行）在模型名/对外名中一律拒绝。 */
const CONTROL_CHAR = /\p{Cc}/u;

const modelTypeSchema = z.enum(AI_MODEL_TYPES);

function priceTextSchema(label: string, max: number, decimals: number) {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) return;
    const number = Number(text);
    if (!Number.isFinite(number)) {
      ctx.addIssue({ code: 'custom', message: `${label}必须是数字` });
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

function unitSizeTextSchema() {
  return z.string().superRefine((value, ctx) => {
    const text = value.trim();
    if (!text) return;
    const number = Number(text);
    if (!Number.isInteger(number)) {
      ctx.addIssue({ code: 'custom', message: '单位数量必须是整数' });
      return;
    }
    if (number < 1) {
      ctx.addIssue({ code: 'custom', message: '单位数量必须是大于 0 的整数' });
      return;
    }
    if (number > UNIT_SIZE_MAX) {
      ctx.addIssue({ code: 'custom', message: `单位数量不能超过 ${UNIT_SIZE_MAX}` });
    }
  });
}

/** 行价格表单（configured=false 时仅保留旧值，不生效、不参与校验）。 */
export const rowPricingSchema = z.object({
  configured: z.boolean(),
  stored: z.boolean(),
  mode: z.enum(AI_PRICING_MODES),
  expression: z.string().max(EXPRESSION_MAX, `表达式不能超过 ${EXPRESSION_MAX} 个字符`),
  input: priceTextSchema('输入价格', PRICE_MAX, 6),
  output: priceTextSchema('输出价格', PRICE_MAX, 6),
  cacheWrite: priceTextSchema('缓存写入价格', PRICE_MAX, 6),
  cacheRead: priceTextSchema('缓存读取价格', PRICE_MAX, 6),
  request: priceTextSchema('每次请求价格', PRICE_MAX, 6),
  multiplier: priceTextSchema('倍率', MULTIPLIER_MAX, 4),
  unit: z.enum(BILLING_UNIT_VALUES),
  unitSize: unitSizeTextSchema(),
  unitPrice: priceTextSchema('单位价格', PRICE_MAX, 6),
});

export type AiRowPricingValues = z.infer<typeof rowPricingSchema>;

export function emptyRowPricing(modelType = 'chat'): AiRowPricingValues {
  const unit = aiDefaultBillingUnit(modelType) as AiBillingUnit;
  return {
    configured: false,
    stored: false,
    mode: 'usage',
    expression: '',
    input: '',
    output: '',
    cacheWrite: '',
    cacheRead: '',
    request: '',
    multiplier: '1',
    unit,
    unitSize: String(AI_UNIT_DEFAULT_SIZE[unit]),
    unitPrice: '',
  };
}

/** 单条端点路径：必须 / 开头；拒绝协议/查询串/反斜杠/..。 */
export const endpointPathSchema = z
  .string()
  .trim()
  .min(1, '端点路径不能为空')
  .max(ENDPOINT_PATH_MAX, `端点路径不能超过 ${ENDPOINT_PATH_MAX} 个字符`)
  .superRefine((value, ctx) => {
    if (!value.startsWith('/')) {
      ctx.addIssue({ code: 'custom', message: '路径需以 / 开头' });
      return;
    }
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

export const endpointTypeSchema = z
  .string()
  .trim()
  .min(1, '端点类型不能为空')
  .max(ENDPOINT_TYPE_MAX, `端点类型不能超过 ${ENDPOINT_TYPE_MAX} 个字符`)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/,
    '端点类型只能包含字母、数字、点、下划线、冒号与连字符',
  );

export const endpointNameSchema = z
  .string()
  .trim()
  .min(1, '端点名称不能为空')
  .max(ENDPOINT_NAME_MAX, `端点名称不能超过 ${ENDPOINT_NAME_MAX} 个字符`)
  .refine((value) => !CONTROL_CHAR.test(value), '端点名称不能包含换行或控制字符');

export const endpointValueSchema = z.object({
  name: endpointNameSchema,
  type: endpointTypeSchema,
  path: endpointPathSchema,
  method: z.enum(['POST', 'GET']),
});

/** 原始模型名（映射）：trim、非空、≤200、无控制字符；资源内唯一由 refine/validation 负责。 */
export const mappingValueSchema = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    const error = validateMappingName(value);
    if (error) ctx.addIssue({ code: 'custom', message: error });
  });

/** 行预算表单（只保存/回读，不执行）；字符串空 = 未设置。 */
export const rowBudgetSchema = z.object({
  enabled: z.boolean(),
  dailyTokens: z.string(),
  monthlyTokens: z.string(),
  dailyCost: z.string(),
  monthlyCost: z.string(),
  softPercent: z.string(),
  hardAction: z.enum(['reject', 'warn']),
});

/**
 * 单行模型（原始值）：
 * - model = 上游模型名；mappings = 对外名（≥1）；
 * - type 为 '' = 回退资源级 ai_model_type；
 * - endpoints 为行端点真源（0–16 条；空=未配置，使用类型默认端点；
 *   非对话最多 1 条由 rowEndpointIssues 校验）。
 */
export const modelRowSchema = z.object({
  model: z
    .string()
    .trim()
    .min(1, '模型名称不能为空')
    .max(MODEL_NAME_MAX, `模型名称不能超过 ${MODEL_NAME_MAX} 个字符`)
    .refine((value) => !CONTROL_CHAR.test(value), '模型名称不能包含换行或控制字符'),
  mappings: z
    .array(mappingValueSchema)
    .min(1, '每个模型至少保留 1 个对外名')
    .superRefine((list, ctx) => {
      const seen = new Set<string>();
      list.forEach((name, index) => {
        if (!name) return;
        if (!seen.has(name)) {
          seen.add(name);
          return;
        }
        ctx.addIssue({ code: 'custom', path: [index], message: `该模型内对外名重复：${name}` });
      });
    }),
  enabled: z.boolean(),
  type: z.union([z.literal(''), modelTypeSchema]),
  endpoints: z
    .array(endpointValueSchema)
    .max(AI_ENDPOINT_MAX, `对话模型最多 ${AI_ENDPOINT_MAX} 条端点`),
  pricing: rowPricingSchema,
  budget: rowBudgetSchema,
});

/** 模型行数组：0 行合法（新建的 0 模型集群可先保存连接，稍后补模型）。 */
export const modelRowsSchema = z
  .array(modelRowSchema)
  .max(AI_MODEL_MAX, `单个资源最多 ${AI_MODEL_MAX} 个模型`);

export type AiModelRowValues = z.infer<typeof modelRowSchema>;

export interface EmptyModelRowContext {
  modelType?: string;
  chatProtocol?: string;
}

/** 新行：上游名与对外名留空（由 UI 默认同步）；端点按行有效类型的默认预设生成。 */
export function emptyModelRow(context: EmptyModelRowContext = {}): AiModelRowValues {
  const modelType = context.modelType || 'chat';
  const endpoints = defaultEndpointValuesForType(
    modelType,
    context.chatProtocol || 'anthropic',
  ).map((endpoint) => ({
    name: endpoint.name,
    type: endpoint.type,
    path: endpoint.path,
    method: endpoint.method === 'GET' ? ('GET' as const) : ('POST' as const),
  }));
  return {
    model: '',
    mappings: [],
    enabled: true,
    type: '',
    endpoints,
    pricing: emptyRowPricing(modelType),
    budget: emptyRowBudget(),
  };
}

export type AiRowBudgetValues = RowBudgetValues;
