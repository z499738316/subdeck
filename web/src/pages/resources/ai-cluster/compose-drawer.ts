/*
 * 模型抽屉对外接口的组合：状态快照 + 动作集合。
 * 从 use-model-drawer.ts 拆出，返回的 ModelDrawer 键以 model-drawer-types.ts 为准。
 */
import { AI_MODEL_TYPE_SHORT } from '@/lib/ai-models';
import type { ModelDrawer } from './model-drawer-types';
import type {
  useBasicActions,
  useBudgetActions,
  useEndpointActions,
  usePricingActions,
  useTypeActions,
} from './use-model-drawer-actions';
import type { useDrawerCore } from './use-model-drawer-core';
import type { useDrawerPricingState } from './use-model-drawer-pricing';
import type { DrawerErrorState } from './types';

interface DrawerComposeInput {
  core: ReturnType<typeof useDrawerCore>;
  basic: ReturnType<typeof useBasicActions>;
  endpoints: ReturnType<typeof useEndpointActions>;
  pricingActions: ReturnType<typeof usePricingActions>;
  budget: ReturnType<typeof useBudgetActions>;
  types: ReturnType<typeof useTypeActions>;
  errors: DrawerErrorState;
  done: () => boolean;
  effectiveType: string;
  pricing: ReturnType<typeof useDrawerPricingState>;
}

export function composeDrawer(input: DrawerComposeInput): ModelDrawer {
  const { core, basic, endpoints, pricingActions, budget, types, errors, effectiveType, pricing } =
    input;
  return {
    target: core.target,
    draft: core.draft,
    effectiveType,
    typeShort: AI_MODEL_TYPE_SHORT[effectiveType] ?? effectiveType,
    dirty: core.dirty,
    attempted: core.attempted,
    errors,
    confirmCloseOpen: core.confirmCloseOpen,
    pendingType: core.pendingType,
    typeChangeMessage: types.typeChangeMessage,
    endpointTexts: core.endpointTexts,
    endpointErrors: core.endpointErrors,
    canAddEndpoint: endpoints.canAddEndpoint,
    addTypeOptions: endpoints.addTypeOptions,
    pricingEnabled: pricing.pricingEnabled,
    effectivePricing: pricing.effectivePricing,
    pricingSummary: pricing.pricingSummary,
    pricingAllZero: pricing.pricingAllZero,
    open: core.open,
    requestClose: core.requestClose,
    closeNow: core.closeNow,
    confirmClose: core.confirmClose,
    stayOpen: core.stayOpen,
    done: input.done,
    update: basic,
    setEndpointJson: endpoints.setEndpointJson,
    updateEndpoint: endpoints.updateEndpoint,
    removeEndpoint: endpoints.removeEndpoint,
    addEndpoint: endpoints.addEndpoint,
    resetEndpointsToDefault: endpoints.resetEndpointsToDefault,
    updatePricing: pricingActions.updatePricing,
    setPricingEnabled: pricingActions.setPricingEnabled,
    setBudgetField: budget.setBudgetField,
    requestTypeChange: types.requestTypeChange,
    confirmTypeChange: types.confirmTypeChange,
    cancelTypeChange: types.cancelTypeChange,
  };
}
