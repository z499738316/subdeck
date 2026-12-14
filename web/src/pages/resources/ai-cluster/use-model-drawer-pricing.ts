/*
 * 模型抽屉的价格派生：仅行价/未计费；单位按行有效类型默认。
 * 无集群默认、无继承；关闭计费时保留数值但不生效。
 */
import { aiPricingAllZero, aiPricingSummary } from '@/lib/ai-cluster';
import { normalizeAiPricing } from '@/lib/ai-model-pricing';
import type { DrawerCore } from './use-model-drawer-core';

export function useDrawerPricingState(core: DrawerCore, effectiveType: string) {
  const pricing = core.draft?.pricing;
  const pricingEnabled = pricing?.configured === true;
  const effectivePricing = normalizeAiPricing(pricing ?? {}, effectiveType);
  return {
    pricingEnabled,
    effectivePricing,
    pricingSummary: pricingEnabled ? aiPricingSummary(effectivePricing) : '未计费',
    pricingAllZero: pricingEnabled && aiPricingAllZero(effectivePricing),
  };
}
