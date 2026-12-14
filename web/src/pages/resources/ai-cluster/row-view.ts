/*
 * 模型卡片/抽屉共用的行展示派生（只读）：上游模型名、类型、对外名、端点摘要、价格来源、行错误。
 * 不写回表单；表单行有效视图来自 formModelRows（与 ai.models 同一语义）。
 */
import type { FieldErrors } from 'react-hook-form';
import { AI_MODEL_TYPE_SHORT, type AiPricingSource } from '@/lib/ai-models';
import { aiPricingAllZero, aiPricingSummary } from '@/lib/ai-cluster';
import { mappingSummary } from '@/lib/ai-model-mappings';
import { formModelRows, formRowEndpointsInherited } from '../ai-model/form-models';
import type { AiModelFormValues } from '../ai-model/schema';
import {
  inheritedEndpointLabel,
  rowEndpointSummary,
  type RowEndpointSummary,
} from '../ai-model/row-endpoints';
import { clusterErrorItems } from './cluster-errors';
import type { ModelEnabledFilter, ModelFilterState } from './types';

export interface ClusterRowView {
  index: number;
  /** 上游模型名（实际发给上游）。 */
  model: string;
  modelLabel: string;
  enabled: boolean;
  effectiveType: string;
  typeShort: string;
  typeInherited: boolean;
  mappings: string[];
  mappingCount: number;
  mappingPreview: string;
  mappingTitle: string;
  endpoints: RowEndpointSummary;
  /** 行端点为空：展示“未配置（自动：…）”，路由/测试使用类型默认端点。 */
  endpointsInherited: boolean;
  endpointsAutoText: string;
  pricingSource: AiPricingSource;
  pricingLabel: '本行' | '未计费';
  pricingSummary: string;
  pricingAllZero: boolean;
  errorCount: number;
  errorTexts: string[];
}

const PRICING_LABELS: Record<AiPricingSource, ClusterRowView['pricingLabel']> = {
  row: '本行',
  none: '未计费',
};

export function clusterRowView(values: AiModelFormValues, index: number): ClusterRowView | null {
  const row = formModelRows(values)[index];
  if (!row) return null;
  const mappings = Array.isArray(row.mappings) ? row.mappings : [];
  const mappingCount = mappings.length;
  const endpointsInherited = formRowEndpointsInherited(values, index);
  return {
    index,
    model: row.model,
    modelLabel: row.model || '未命名模型',
    enabled: row.enabled,
    effectiveType: row.effectiveType,
    typeShort: AI_MODEL_TYPE_SHORT[row.effectiveType] ?? row.effectiveType,
    typeInherited: row.typeInherited,
    mappings,
    mappingCount,
    mappingPreview: mappingCount ? mappingSummary(mappings) : '没有对外名',
    mappingTitle: mappingCount ? mappings.join('、') : '没有对外名',
    endpoints: rowEndpointSummary(row.effectiveEndpoints),
    endpointsInherited,
    endpointsAutoText: endpointsInherited ? inheritedEndpointLabel(row.effectiveEndpoints) : '',
    pricingSource: row.pricingSource,
    pricingLabel: PRICING_LABELS[row.pricingSource],
    pricingSummary:
      row.pricingSource === 'none' ? '未计费' : aiPricingSummary(row.effectivePricing),
    pricingAllZero: row.pricingSource !== 'none' && aiPricingAllZero(row.effectivePricing),
    errorCount: 0,
    errorTexts: [],
  };
}

export function clusterRowViews(values: AiModelFormValues): ClusterRowView[] {
  return formModelRows(values)
    .map((_, index) => clusterRowView(values, index))
    .filter((row): row is ClusterRowView => row !== null);
}

/** 行内错误文本（不含上游名/对外名前缀；卡片行下方展示；对外名错误在映射 Tab 展示）。 */
export function clusterRowErrorTexts(
  errors: FieldErrors<AiModelFormValues>,
  values: AiModelFormValues,
  index: number,
): string[] {
  const rows = formModelRows(values);
  return clusterErrorItems(errors, rows)
    .filter((item) => item.field === `models.${index}` || item.field.startsWith(`models.${index}.`))
    .filter((item) => !item.field.startsWith(`models.${index}.mappings`))
    .map((item) => `${item.label.replace(/^模型 \d+（.*?）(?: · )?/, '')}：${item.message}`);
}

export function withRowErrors(
  row: ClusterRowView,
  errors: FieldErrors<AiModelFormValues>,
  values: AiModelFormValues,
): ClusterRowView {
  const texts = clusterRowErrorTexts(errors, values, row.index);
  return { ...row, errorCount: texts.length, errorTexts: texts };
}

/** 本地视图筛选（模型卡片）：搜索上游模型名 + 全部对外名 + 有效类型 + 行启用状态。 */
export function filterRowIndexes(values: AiModelFormValues, filter: ModelFilterState): number[] {
  const keyword = filter.query.trim().toLowerCase();
  return formModelRows(values)
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => {
      const haystack = [row.model, ...(row.mappings ?? [])].join('\n').toLowerCase();
      if (keyword && !haystack.includes(keyword)) return false;
      if (filter.type !== 'all' && row.effectiveType !== filter.type) return false;
      if (filter.enabled !== 'all' && row.enabled !== (filter.enabled === 'on')) return false;
      return true;
    })
    .map(({ index }) => index);
}

export function modelFilterEnabledMatches(filter: ModelEnabledFilter, enabled: boolean): boolean {
  return filter === 'all' || enabled === (filter === 'on');
}
