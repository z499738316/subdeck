import type { PricingFieldValues } from './pricing-values';

/** 计费区共享的最窄编辑器视图：只读取价格字段值。 */
export interface PricingEditorView {
  values: PricingFieldValues;
}
