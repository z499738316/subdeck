import type { z } from 'zod';
import { findDuplicateMappings } from '@/lib/ai-model-mappings';
import { hasRowBudgetValues, validateRowBudget, type RowBudgetErrors } from '@/lib/ai-model-budget';
import { billingUnitsFor, normalizeModelType } from './constants';
import { rowEndpointIssues } from './row-endpoints';
import type { AiModelFormValues } from './schema';

export type RefineCtx = z.RefinementCtx;

function addDuplicateMappingIssues(values: AiModelFormValues, ctx: RefineCtx): void {
  const rows = (values.models ?? []).map((row) => ({
    model: row.model,
    mappings: row.mappings,
  }));
  for (const duplicate of findDuplicateMappings(rows)) {
    const message =
      duplicate.index === duplicate.firstIndex
        ? `该模型内对外名重复：${duplicate.name}`
        : `与模型 ${duplicate.firstIndex + 1} 的对外名重复`;
    ctx.addIssue({
      code: 'custom',
      path: ['models', duplicate.index, 'mappings', duplicate.j],
      message,
    });
  }
}

/** 行价格校验：只校验 configured=true 的行；未计费行原样保留旧值。 */
function addRowPricingIssues(
  row: AiModelFormValues['models'][number],
  index: number,
  values: AiModelFormValues,
  ctx: RefineCtx,
): void {
  const pricing = row.pricing;
  if (!pricing?.configured) return;
  const effectiveType = normalizeModelType(row.type || values.modelType);
  const base = ['models', index, 'pricing'];
  if (effectiveType === 'chat' && pricing.mode === 'per_unit') {
    ctx.addIssue({
      code: 'custom',
      path: [...base, 'mode'],
      message: '对话模型不支持按单位计费，请使用按量、按次或表达式',
    });
  }
  if (pricing.mode === 'per_unit') {
    if (!billingUnitsFor(effectiveType).includes(pricing.unit)) {
      ctx.addIssue({
        code: 'custom',
        path: [...base, 'unit'],
        message: '计费单位与模型类型不兼容',
      });
    }
    const size = pricing.unitSize.trim();
    if (!size || !Number.isInteger(Number(size)) || Number(size) < 1) {
      ctx.addIssue({
        code: 'custom',
        path: [...base, 'unitSize'],
        message: '单位数量必须是大于 0 的整数',
      });
    }
  }
  if (pricing.mode === 'expression' && !pricing.expression.trim()) {
    ctx.addIssue({
      code: 'custom',
      path: [...base, 'expression'],
      message: '表达式计费启用后必须填写表达式',
    });
  }
}

/** 行预算：启用或已填值时校验数值；错误路径 models.<i>.budget.<field>。 */
function addRowBudgetIssues(
  row: AiModelFormValues['models'][number],
  index: number,
  ctx: RefineCtx,
): void {
  if (!row.budget || !hasRowBudgetValues(row.budget)) return;
  const errors: RowBudgetErrors = validateRowBudget(row.budget);
  for (const [field, message] of Object.entries(errors)) {
    if (!message) continue;
    ctx.addIssue({
      code: 'custom',
      path: ['models', index, 'budget', field],
      message,
    });
  }
}

/** 行级校验：资源内映射唯一、行端点规则、行价格、行预算（按行有效类型）。 */
export function validateModelRows(values: AiModelFormValues, ctx: RefineCtx): void {
  const models = values.models ?? [];
  addDuplicateMappingIssues(values, ctx);
  models.forEach((row, index) => addRowPricingIssues(row, index, values, ctx));
  models.forEach((row, index) => addRowBudgetIssues(row, index, ctx));
  models.forEach((_, index) => addRowEndpointIssues(values, index, ctx));
}

export interface SimpleIssue {
  path: string;
  message: string;
}

/**
 * 单行端点校验（schema/测试连接/抽屉复用）：按原始行端点，路径 models.<i>.endpoints...。
 * 空数组合法（未配置，使用类型默认端点）；非对话 >1 在这里单独报。
 */
export function validateRowEndpoints(values: AiModelFormValues, index: number): SimpleIssue[] {
  const row = values.models?.[index];
  if (!row) return [];
  const effectiveType = normalizeModelType(row.type || values.modelType);
  const countLimit = effectiveType !== 'chat' && (row.endpoints?.length ?? 0) > 0;
  return rowEndpointIssues(row.endpoints, effectiveType, { countLimit }).map((issue) => {
    const parts = ['models', String(index), 'endpoints'];
    if (issue.endpointIndex !== undefined) parts.push(String(issue.endpointIndex));
    if (issue.field) parts.push(issue.field);
    return { path: parts.join('.'), message: issue.message };
  });
}

function addRowEndpointIssues(values: AiModelFormValues, index: number, ctx: RefineCtx): void {
  for (const issue of validateRowEndpoints(values, index)) {
    const path = issue.path.split('.');
    ctx.addIssue({
      code: 'custom',
      path: path.map((part) => (/^\d+$/.test(part) ? Number(part) : part)),
      message: issue.message,
    });
  }
}
