import type { AiPricingMode } from '@/lib/ai-models';
import type { BillingUnit } from '../constants';

/** 行价格字段组的值（与表单/抽屉草稿无关的受控视图）。 */
export interface PricingFieldValues {
  mode: AiPricingMode;
  expression: string;
  input: string;
  output: string;
  cacheWrite: string;
  cacheRead: string;
  request: string;
  multiplier: string;
  unit: BillingUnit;
  unitSize: string;
  unitPrice: string;
}

export type PricingFieldKey =
  | 'mode'
  | 'expression'
  | 'input'
  | 'output'
  | 'cacheWrite'
  | 'cacheRead'
  | 'request'
  | 'multiplier'
  | 'unit'
  | 'unitSize'
  | 'unitPrice';

/** 兼容旧调用：价格字段值已是预览所需形状，直接返回副本。 */
export function pricingPreviewValues(
  values: PricingFieldValues,
  _modelType?: string,
): PricingFieldValues {
  return { ...values };
}
