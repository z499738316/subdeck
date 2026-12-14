/*
 * AI 集群编辑器的共享类型与小常量（P1a 1a 契约）。
 * 模型=上游模型，映射=原始/对外名；三 Tab（基础信息/模型/模型映射）。
 */
export const CLUSTER_TABS = ['basic', 'models', 'mappings'] as const;
export type ClusterTab = (typeof CLUSTER_TABS)[number];

export const CLUSTER_TAB_LABELS: Record<ClusterTab, string> = {
  basic: '基础信息',
  models: '模型',
  mappings: '模型映射',
};

export type DrawerMode = 'create' | 'edit' | 'copy';
export type DrawerSection = 'basic' | 'endpoints' | 'pricing' | 'budget';
export type DrawerField = 'model' | 'type' | 'enabled';
/** 端点行只有名称输入与单行 JSON；path/method/type 错误都定位到 JSON。 */
export type EndpointField = 'name' | 'json';

/** 模型抽屉目标：index 对 create 是追加位置（原行数），对 edit/copy 是源行号。 */
export interface DrawerTarget {
  index: number;
  mode: DrawerMode;
  section?: DrawerSection;
  field?: DrawerField;
  endpointIndex?: number;
  endpointField?: EndpointField;
  /** 价格字段（mode/unit/unitSize/unitPrice/input/output/...）。 */
  pricingField?: string;
  /** 模型预算字段（enabled/dailyTokens/...）。 */
  budgetField?: string;
}

export type ModelEnabledFilter = 'all' | 'on' | 'off';

export interface ModelFilterState {
  query: string;
  type: string;
  enabled: ModelEnabledFilter;
}

export interface DrawerErrorState {
  count: number;
  basic: string[];
  endpoints: string[];
  pricing: string[];
  budget: string[];
  basicFields: Partial<Record<DrawerField, string>>;
  endpointFields: Record<number, Partial<Record<EndpointField, string>>>;
  pricingFields: Record<string, string>;
  budgetFields: Record<string, string>;
  first:
    | {
        section: DrawerSection;
        field?: string;
        endpointIndex?: number;
        endpointField?: EndpointField;
        pricingField?: string;
        budgetField?: string;
      }
    | undefined;
}
