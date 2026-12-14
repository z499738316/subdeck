/*
 * 模型抽屉的纯草稿逻辑：校验、提交补丁与类型切换文案。
 * 不依赖 React；hooks 只做状态与事件编排。
 * 抽屉不显示/不管理 mappings：提交时保留草稿中的对外名（trim、去重，空则同名）。
 */
import type { useForm } from 'react-hook-form';
import type { FieldPath } from 'react-hook-form';
import { AI_ENDPOINT_MAX, endpointCompatibleWithType, endpointTypeShort } from '@/lib/ai-endpoints';
import { validateRowBudget, type RowBudgetValues } from '@/lib/ai-model-budget';
import { AI_PRICING_MODES, aiBillingUnitCompatible } from '@/lib/ai-model-pricing';
import { AI_MODEL_TYPES, normalizeModelType } from '@/lib/ai-models';
import {
  ENDPOINT_NAME_MAX,
  EXPRESSION_MAX,
  MODEL_NAME_MAX,
  MULTIPLIER_MAX,
  PRICE_MAX,
  UNIT_SIZE_MAX,
} from '../ai-model/constants';
import type { AiModelFormValues, AiModelRowValues } from '../ai-model/schema';
import type {
  DrawerErrorState,
  DrawerField,
  DrawerSection,
  DrawerTarget,
  EndpointField,
} from './types';

const CONTROL_CHAR = /\p{Cc}/u;

export function effectiveTypeOf(draft: AiModelRowValues, resourceType: string): string {
  return normalizeModelType(draft.type || resourceType);
}

/** 提交/展示用的对外名：trim、去空、数组内去重；空且上游名非空时默认同名。 */
export function materializeMappings(draft: AiModelRowValues): string[] {
  const unique: string[] = [];
  for (const raw of draft.mappings ?? []) {
    const value = String(raw ?? '').trim();
    if (!value || unique.includes(value)) continue;
    unique.push(value);
  }
  if (!unique.length && draft.model.trim()) unique.push(draft.model.trim());
  return unique;
}

function methodOf(value: string): 'GET' | 'POST' {
  return String(value ?? '').toUpperCase() === 'GET' ? 'GET' : 'POST';
}

export function draftPayload(draft: AiModelRowValues): AiModelRowValues {
  return {
    model: draft.model.trim(),
    mappings: materializeMappings(draft),
    enabled: draft.enabled,
    type: draft.type,
    endpoints: draft.endpoints.map((endpoint) => ({
      name: String(endpoint.name ?? '').trim() || endpointTypeShort(String(endpoint.type ?? '')),
      type: String(endpoint.type ?? '').trim(),
      path: String(endpoint.path ?? '').trim(),
      method: methodOf(endpoint.method),
    })),
    pricing: { ...draft.pricing },
    budget: { ...draft.budget },
  };
}

function numberProblem(value: string, label: string, max: number, decimals = 6): string | null {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const number = Number(text);
  if (!Number.isFinite(number)) return `${label}必须是数字`;
  if (number < 0) return `${label}不能为负数`;
  if (number > max) return `${label}不能超过 ${max}`;
  const fraction = text.includes('.') ? (text.split('.')[1] ?? '') : '';
  if (fraction.replace(/0+$/, '').length > decimals) return `${label}最多 ${decimals} 位小数`;
  return null;
}

function basicIssues(draft: AiModelRowValues): {
  texts: string[];
  fields: DrawerErrorState['basicFields'];
} {
  const texts: string[] = [];
  const fields: DrawerErrorState['basicFields'] = {};
  const model = draft.model.trim();
  if (!model) {
    texts.push('上游模型名不能为空');
    fields.model = '上游模型名不能为空';
  } else if (CONTROL_CHAR.test(model)) {
    texts.push('上游模型名不能包含换行或控制字符');
    fields.model = '上游模型名不能包含换行或控制字符';
  } else if (model.length > MODEL_NAME_MAX) {
    texts.push(`上游模型名不能超过 ${MODEL_NAME_MAX} 个字符`);
    fields.model = `上游模型名不能超过 ${MODEL_NAME_MAX} 个字符`;
  }
  if (draft.type !== '' && !(AI_MODEL_TYPES as readonly string[]).includes(draft.type)) {
    texts.push('模型类型不合法');
    fields.type = '模型类型不合法';
  }
  return { texts, fields };
}

function endpointNameIssue(
  name: string,
  index: number,
  endpoints: AiModelRowValues['endpoints'],
): string | null {
  if (!name) return '名称不能为空。';
  if (name.length > ENDPOINT_NAME_MAX) return `名称不能超过 ${ENDPOINT_NAME_MAX} 个字符。`;
  if (CONTROL_CHAR.test(name)) return '名称不能包含换行或控制字符。';
  const duplicate = endpoints.some(
    (other, current) => current < index && String(other.name ?? '').trim() === name,
  );
  return duplicate ? `端点名称重复：${name}。` : null;
}

function endpointJsonIssue(
  endpoint: AiModelRowValues['endpoints'][number],
  index: number,
  endpoints: AiModelRowValues['endpoints'],
  effectiveType: string,
  jsonError: string | undefined,
): string | null {
  if (jsonError) return jsonError;
  const name = String(endpoint.name ?? '').trim();
  const type = String(endpoint.type ?? '').trim();
  const path = String(endpoint.path ?? '').trim();
  const method = methodOf(endpoint.method);
  if (!type) return '端点类型不能为空。';
  const duplicate = endpoints.some(
    (other, current) =>
      current < index &&
      String(other.type ?? '')
        .trim()
        .toLowerCase() === type.toLowerCase(),
  );
  if (duplicate) return `端点类型重复：${type}。`;
  const compatible = endpointCompatibleWithType(effectiveType, { name, type, path, method });
  return compatible ? null : '端点类型与模型类型不兼容。';
}

function endpointRowErrors(
  endpoint: AiModelRowValues['endpoints'][number],
  index: number,
  endpoints: AiModelRowValues['endpoints'],
  effectiveType: string,
  endpointErrors: Record<number, string>,
): Partial<Record<EndpointField, string>> {
  const fields: Partial<Record<EndpointField, string>> = {};
  const nameError = endpointNameIssue(String(endpoint.name ?? '').trim(), index, endpoints);
  if (nameError) fields.name = nameError;
  const jsonError = endpointJsonIssue(
    endpoint,
    index,
    endpoints,
    effectiveType,
    endpointErrors[index],
  );
  if (jsonError) fields.json = jsonError;
  return fields;
}

function endpointIssues(
  draft: AiModelRowValues,
  effectiveType: string,
  endpointErrors: Record<number, string>,
): {
  texts: string[];
  fields: DrawerErrorState['endpointFields'];
  first: DrawerErrorState['first'];
} {
  const texts: string[] = [];
  const fields: DrawerErrorState['endpointFields'] = {};
  const endpoints = draft.endpoints ?? [];
  // 端点可选：空数组=未配置，保存/测试使用类型默认端点；非空时校验数量与逐行规则。
  if (effectiveType !== 'chat' && endpoints.length > 1) texts.push('非对话模型只能有 1 条端点。');
  else if (effectiveType === 'chat' && endpoints.length > AI_ENDPOINT_MAX)
    texts.push(`对话模型最多 ${AI_ENDPOINT_MAX} 条端点。`);
  endpoints.forEach((endpoint, index) => {
    const rowFields = endpointRowErrors(endpoint, index, endpoints, effectiveType, endpointErrors);
    if (Object.keys(rowFields).length) fields[index] = rowFields;
  });
  let first: DrawerErrorState['first'];
  if (texts.length) first = { section: 'endpoints' };
  else {
    const index = Object.keys(fields)
      .map(Number)
      .sort((a, b) => a - b)[0];
    if (index !== undefined) {
      const order: EndpointField[] = ['name', 'json'];
      const field = order.find((item) => fields[index]?.[item]);
      first = { section: 'endpoints', endpointIndex: index, endpointField: field };
    }
  }
  return { texts, fields, first };
}

function pricingIssues(
  draft: AiModelRowValues,
  effectiveType: string,
): { texts: string[]; fields: Record<string, string>; firstField?: string } {
  const fields: Record<string, string> = {};
  const pricing = draft.pricing;
  if (pricing.configured !== true) return { texts: [], fields };
  const add = (field: string, message: string) => {
    if (!fields[field]) fields[field] = message;
  };
  if (!(AI_PRICING_MODES as readonly string[]).includes(pricing.mode)) {
    add('mode', '计费方式不合法');
  } else if (effectiveType === 'chat' && pricing.mode === 'per_unit') {
    add('mode', '对话模型不支持按单位计费');
  }
  const unit = String(pricing.unit ?? '').trim();
  if (unit && !aiBillingUnitCompatible(effectiveType, unit)) {
    add('unit', '计费单位与模型类型不兼容');
  }
  if (pricing.mode === 'per_unit') {
    const size = String(pricing.unitSize ?? '').trim();
    if (size) {
      const number = Number(size);
      if (!Number.isInteger(number) || number < 1 || number > UNIT_SIZE_MAX) {
        add('unitSize', '单位数量必须是大于 0 的整数');
      }
    }
    const unitProblem = numberProblem(pricing.unitPrice, '单位价格', PRICE_MAX);
    if (unitProblem) add('unitPrice', unitProblem);
  }
  for (const [field, label] of [
    ['input', '输入价格'],
    ['output', '输出价格'],
    ['cacheWrite', '缓存写入价格'],
    ['cacheRead', '缓存读取价格'],
    ['request', '每次请求价格'],
    ['multiplier', '倍率'],
  ] as const) {
    const problem = numberProblem(
      pricing[field],
      label,
      field === 'multiplier' ? MULTIPLIER_MAX : PRICE_MAX,
      field === 'multiplier' ? 4 : 6,
    );
    if (problem) add(field, problem);
  }
  if (pricing.mode === 'expression') {
    const expression = String(pricing.expression ?? '').trim();
    if (!expression) add('expression', '表达式不能为空');
    else if (expression.length > EXPRESSION_MAX)
      add('expression', `表达式不能超过 ${EXPRESSION_MAX} 个字符`);
  }
  const texts = Object.values(fields);
  const firstField = Object.keys(fields)[0];
  return { texts, fields, firstField };
}

function budgetIssues(budget: RowBudgetValues | undefined): {
  texts: string[];
  fields: Record<string, string>;
  firstField?: string;
} {
  const fields: Record<string, string> = {};
  if (budget) {
    const result = validateRowBudget(budget);
    for (const [field, message] of Object.entries(result)) {
      if (message) fields[field] = message;
    }
  }
  return { texts: Object.values(fields), fields, firstField: Object.keys(fields)[0] };
}

function endpointFieldCount(fields: DrawerErrorState['endpointFields']): number {
  return Object.values(fields).reduce(
    (sum, row) => sum + Object.values(row).filter(Boolean).length,
    0,
  );
}

export function validateDraft(
  draft: AiModelRowValues,
  resourceType: string,
  endpointErrors: Record<number, string> = {},
): DrawerErrorState {
  const basic = basicIssues(draft);
  const effectiveType = effectiveTypeOf(draft, resourceType);
  const endpoints = endpointIssues(draft, effectiveType, endpointErrors);
  const pricing = pricingIssues(draft, effectiveType);
  const budget = budgetIssues(draft.budget);
  let first: DrawerErrorState['first'];
  if (basic.texts.length) {
    const field = (basic.fields.model ? 'model' : 'type') as DrawerField;
    first = { section: 'basic' as DrawerSection, field };
  } else if (endpoints.first) first = endpoints.first;
  else if (pricing.texts.length) {
    first = { section: 'pricing', pricingField: pricing.firstField };
  } else if (budget.texts.length) {
    first = { section: 'budget', budgetField: budget.firstField };
  }
  return {
    count:
      basic.texts.length +
      endpoints.texts.length +
      endpointFieldCount(endpoints.fields) +
      pricing.texts.length +
      budget.texts.length,
    basic: basic.texts,
    endpoints: endpoints.texts,
    pricing: pricing.texts,
    budget: budget.texts,
    basicFields: basic.fields,
    endpointFields: endpoints.fields,
    pricingFields: pricing.fields,
    budgetFields: budget.fields,
    first,
  };
}

interface CommitInput {
  form: ReturnType<typeof useForm<AiModelFormValues>>;
  target: DrawerTarget;
  payload: AiModelRowValues;
}

/** 写入表单草稿并返回提交后的行号（create=追加、copy=源行之后、edit=原行）。 */
export function commitDraft({ form, target, payload }: CommitInput): number {
  const rows = form.getValues('models') ?? [];
  if (target.mode === 'edit' && target.index >= 0 && target.index < rows.length) {
    form.setValue(`models.${target.index}` as FieldPath<AiModelFormValues>, payload as never, {
      shouldDirty: true,
      shouldValidate: true,
    });
    return target.index;
  }
  const position =
    target.mode === 'copy' && target.index >= 0 && target.index < rows.length
      ? target.index + 1
      : rows.length;
  const next = [...rows.slice(0, position), payload, ...rows.slice(position)];
  form.setValue('models' as FieldPath<AiModelFormValues>, next as never, {
    shouldDirty: true,
    shouldValidate: true,
  });
  return position;
}

/** 类型切换确认文案：不静默删除端点/价格。 */
export function typeChangeMessage(): string {
  return '端点类型与计费单位可能需要修正。';
}
