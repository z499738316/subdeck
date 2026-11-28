import type { AiEffectivePricing } from '@/lib/ai-model-pricing';
import type { AiModelRowValues, AiRowPricingValues } from '../ai-model/schema';
import type { RowBudgetValues } from '@/lib/ai-model-budget';
import type { DrawerErrorState, DrawerField, DrawerTarget } from './types';

export type ModelRowPatch = Partial<Pick<AiModelRowValues, 'model' | 'enabled' | 'type'>>;

/** 端点行只允许改名称；path/method/type 通过单行 JSON 编辑。 */
export type EndpointPatch = Partial<Pick<AiModelRowValues['endpoints'][number], 'name'>>;

/** 「添加预设」菜单项：内置类型全量展示，不兼容/已添加/超限项禁用并标注原因。 */
export interface EndpointTypeOption {
  value: string;
  label: string;
  disabled: boolean;
  reason?: string;
}

/** 页面/抽屉消费的稳定接口（hooks 可拆分，接口不变）。 */
export interface ModelDrawer {
  target: DrawerTarget | null;
  draft: AiModelRowValues | null;
  effectiveType: string;
  typeShort: string;
  dirty: boolean;
  attempted: boolean;
  errors: DrawerErrorState;
  confirmCloseOpen: boolean;
  pendingType: string | null;
  typeChangeMessage: string;
  /** 每行端点 JSON 文本（源）；draft.endpoints 为最后一次解析成功的结果。 */
  endpointTexts: string[];
  endpointErrors: Record<number, string>;
  canAddEndpoint: boolean;
  /** 全部内置端点类型（11 种）；与当前模型类型不兼容/已添加/超限的项禁用。 */
  addTypeOptions: EndpointTypeOption[];
  pricingEnabled: boolean;
  effectivePricing: AiEffectivePricing;
  pricingSummary: string;
  pricingAllZero: boolean;
  open: (target: DrawerTarget) => void;
  requestClose: () => void;
  closeNow: () => void;
  confirmClose: () => void;
  stayOpen: () => void;
  done: () => boolean;
  update: (patch: ModelRowPatch) => void;
  setEndpointJson: (index: number, text: string) => void;
  updateEndpoint: (index: number, patch: EndpointPatch) => void;
  removeEndpoint: (index: number) => void;
  addEndpoint: (type: string) => void;
  resetEndpointsToDefault: () => void;
  updatePricing: (patch: Partial<AiRowPricingValues>) => void;
  setPricingEnabled: (enabled: boolean) => void;
  setBudgetField: <K extends keyof RowBudgetValues>(field: K, value: RowBudgetValues[K]) => void;
  requestTypeChange: (nextType: string) => void;
  confirmTypeChange: () => void;
  cancelTypeChange: () => void;
}

export type { DrawerField };
