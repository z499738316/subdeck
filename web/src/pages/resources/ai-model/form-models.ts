import type { ResourceAi, ResourceDetail } from '@/lib/api-types';
import { chatProtocolOfEndpoints, normalizeEndpointValues } from '@/lib/ai-endpoints';
import { AI_MODEL_TYPE_SHORT, aiModelRows, type AiModelRowView } from '@/lib/ai-models';
import { normalizeModelType } from './constants';
import type { AiModelFormValues, AiModelRowValues } from './schema';

/**
 * 用共享派生函数计算表单行的有效视图；只用于展示/校验，不写回表单。
 * 表单 models 为空时返回空数组（不伪造行）。行端点为空时保留类型默认端点
 * （端点可选：网关/测试连接/卡片摘要都按默认端点展示）。
 */
export function formModelRows(values: AiModelFormValues): AiModelRowView[] {
  const ai = {
    models: values.models ?? [],
    model: '',
    protocol: formChatProtocol(values, values.protocol ?? 'anthropic'),
    modelType: values.modelType,
    endpoints: [],
    pricing: {},
  } as unknown as ResourceAi;
  return aiModelRows(ai);
}

/** 资源内出现的有效类型（去重）；无行时按资源级类型。 */
export function formEffectiveTypes(values: AiModelFormValues): string[] {
  const rows = formModelRows(values);
  const types = rows.length
    ? rows.map((row) => row.effectiveType)
    : [normalizeModelType(values.modelType)];
  return [...new Set(types)];
}

export function formEnabledModelCount(values: AiModelFormValues): number {
  return (values.models ?? []).filter((row) => row.enabled).length;
}

export function formFirstEnabledModelIndex(values: AiModelFormValues): number {
  const models = values.models ?? [];
  const index = models.findIndex((row) => row.enabled);
  return index >= 0 ? index : 0;
}

export function formTypeSummary(
  values: AiModelFormValues,
  mode: 'label' | 'raw' = 'label',
): string {
  const types = formEffectiveTypes(values);
  if (!types.length) return '';
  const names = types.map((type) => (mode === 'raw' ? type : (AI_MODEL_TYPE_SHORT[type] ?? type)));
  if (mode === 'label' && names.length > 3) return `多类型（${names.length}）`;
  return names.join(' / ');
}

/**
 * 表单默认对话协议：所有行端点中第一个对话协议 → fallback → anthropic。
 * 只用于生成默认端点（新行/类型切换/空行回退），不作为表单字段提交。
 */
export function formChatProtocol(
  values: AiModelFormValues,
  fallbackProtocol = values.protocol ?? 'anthropic',
): 'openai' | 'anthropic' {
  const all = (values.models ?? []).flatMap((row) => row.endpoints ?? []);
  return chatProtocolOfEndpoints(all, fallbackProtocol);
}

/** 指定行的端点（原始值；空数组=未配置，由类型默认端点回退）。 */
export function formRowEndpoints(
  values: AiModelFormValues,
  index: number,
): AiModelRowValues['endpoints'] {
  const row = values.models?.[index];
  if (!row) return [];
  return row.endpoints ?? [];
}

/** 该行是否未配置端点（空数组；读取后使用类型默认端点，不作为错误）。 */
export function formRowEndpointsInherited(values: AiModelFormValues, index: number): boolean {
  return formRowEndpoints(values, index).length === 0;
}

/** 所有行端点总数（含停用行）；用于「M 条端点 · 按模型配置」。 */
export function formEndpointCount(values: AiModelFormValues): number {
  return (values.models ?? []).reduce(
    (sum, _row, index) => sum + formRowEndpoints(values, index).length,
    0,
  );
}

/** 表单中端点为空的行（未配置；保存/网关使用类型默认端点）。 */
export function formInheritedEndpointRows(values: AiModelFormValues): number[] {
  return (values.models ?? [])
    .map((row, index) => ((row.endpoints ?? []).length ? -1 : index))
    .filter((index) => index >= 0);
}

/**
 * 资源原始数据中仍依赖旧资源级端点回退的行（仅 UI 提示用）：
 * 行无 raw endpoints 且资源镜像 endpoints 非空；旧单模型资源（无 models）视为首行。
 */
export function resourceEndpointFallbackRows(resource: ResourceDetail): number[] {
  const ai = resource.ai;
  const mirror = Array.isArray(ai?.endpoints) ? ai.endpoints : [];
  if (!mirror.length) return [];
  const rawModels = Array.isArray(ai?.models) ? ai.models : [];
  if (!rawModels.length) return [0];
  return rawModels
    .map((row, index) => (normalizeEndpointValues(row.endpoints).length === 0 ? index : -1))
    .filter((index) => index >= 0);
}
