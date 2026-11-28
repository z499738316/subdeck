/*
 * 模型抽屉状态编排：一个抽屉实例、草稿不落库；「完成」只写回表单，「保存集群」才 PUT。
 * 纯草稿/校验/提交补丁在 model-drawer-draft.ts；状态骨架见 use-model-drawer-core.ts。
 */
import { composeDrawer } from './compose-drawer';
import {
  useBasicActions,
  useBudgetActions,
  useEndpointActions,
  usePricingActions,
  useTypeActions,
} from './use-model-drawer-actions';
import { useDrawerCore, useDrawerDerived, type DrawerInput } from './use-model-drawer-core';
import { useDrawerPricingState } from './use-model-drawer-pricing';
import type { ModelDrawer } from './model-drawer-types';

export type { ModelDrawer } from './model-drawer-types';

export function useModelDrawer(input: DrawerInput): ModelDrawer {
  const { form, values, resourceType } = input;
  const core = useDrawerCore(values);
  const derived = useDrawerDerived(core, form, resourceType);
  const pricing = useDrawerPricingState(core, derived.effectiveType);
  const basic = useBasicActions(core);
  const endpoints = useEndpointActions(core, derived.effectiveType, values.protocol);
  const pricingActions = usePricingActions(core);
  const budget = useBudgetActions(core);
  const types = useTypeActions(core, derived.effectiveType, resourceType);
  return composeDrawer({
    core,
    basic,
    endpoints,
    pricingActions,
    budget,
    types,
    pricing,
    errors: derived.errors,
    done: derived.done,
    effectiveType: derived.effectiveType,
  });
}
