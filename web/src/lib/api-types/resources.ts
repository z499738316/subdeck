import type {
  AiAuthMode,
  AiProtocol,
  AiThinkingPolicy,
  JsonObject,
  ResourceBehavior,
  ResourceFormat,
  ResourceKind,
  RuleType,
} from './common';

export interface AiEndpoint {
  /** 端点显示名（模型内唯一）；旧数据缺省时读取按内置短名/类型补齐。 */
  name: string;
  type: string;
  path: string;
  method: string;
}

export interface AiLimits {
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  [key: string]: number | null | undefined;
}

export interface AiBudget {
  enabled: boolean;
  dailyTokens: number | null;
  monthlyTokens: number | null;
  dailyCost: number | null;
  monthlyCost: number | null;
  softPercent: number;
  hardAction: string;
}

export interface AiPricing {
  mode: string;
  expression: string;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  request: number;
  multiplier: number;
  configured: boolean;
  unit?: string;
  unitSize?: number;
  unitPrice?: number;
}

export interface AiModelEntry {
  /** 上游模型名（实际发给上游的 model）。 */
  model: string;
  /** 对外名（客户端请求名）；资源内跨全部模型唯一，默认 [model]。 */
  mappings: string[];
  enabled: boolean;
  /** '' = 回退资源级 ai.modelType；否则为 8 类之一。 */
  type: string;
  /** 行端点（名称/类型/路径/方法）；旧数据可缺省，读取时回退资源级/类型默认。 */
  endpoints?: AiEndpoint[];
  /** 行价格（仅 configured===true 生效；缺省/非对象 = 未计费）。 */
  pricing?: Partial<AiPricing>;
  /** 行预算（本轮只保存/回读/版本，不执行）。 */
  budget?: Partial<AiBudget>;
}

export interface ResourceAi {
  protocol: AiProtocol | string;
  /** 首启用行镜像/旧数据视图；新代码以 ai.models[].endpoints 为准。 */
  endpoints: AiEndpoint[];
  baseUrl: string;
  model: string;
  /** 资源内模型列表（原始值；type 留空=资源级回退；不含 upstream/capabilities/typeConfig）。 */
  models?: AiModelEntry[];
  modelType: string;
  capabilities: string[];
  typeConfig: JsonObject;
  limits: AiLimits;
  auth: AiAuthMode | string;
  allowPrivate: boolean;
  thinkingPolicy: AiThinkingPolicy | string;
  /** 是否存在启用密钥（1a：ai_upstream_keys 有序列表）。 */
  hasKey: boolean;
  /** 资源级预算：仅旧数据只读保留，UI 不配置、不执行；模型预算在 models[].budget。 */
  budget: AiBudget;
  pricing: AiPricing;
  [key: string]: unknown;
}

export interface TvboxConfig {
  sites?: JsonObject[];
  lives?: JsonObject[];
  [key: string]: unknown;
}

export interface ResourceStats {
  bytes?: number;
  lines?: number;
  entries?: number;
  sites?: number;
  lives?: number;
  ruleType?: string;
  protocol?: string;
  endpointTypes?: string[];
  model?: string;
  hasKey?: boolean;
  [key: string]: unknown;
}

export interface Resource {
  id: number;
  slug: string;
  name: string;
  kind: ResourceKind;
  ruleType: RuleType | '';
  behavior: ResourceBehavior | string;
  format: ResourceFormat | string;
  interval: number;
  description: string;
  sourceUrl: string;
  sourceAutoUpdate: boolean;
  sourceInterval: number;
  sourceSyncedAt: string;
  sourceCheckedAt: string;
  sourceError: string;
  ai: ResourceAi | null;
  tvbox: TvboxConfig | null;
  enabled: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
  stats: ResourceStats;
  hidden?: boolean;
}

export interface ResourceDetail extends Resource {
  content?: string;
}

export interface ResourceListResponse {
  items: Resource[];
}

export interface ResourceResponse {
  resource: ResourceDetail;
  warnings?: string[];
}

export interface ResourceVersion {
  id: number;
  resourceId: number;
  versionNo: number;
  createdAt: string;
  actor: string;
  source: string;
  contentBytes: number;
  contentHash: string;
  summary: JsonObject;
  restoredFromVersionNo: number | null;
  payloadVersion: number;
  isCurrent: boolean;
  aiFlags?: JsonObject;
}

export interface ResourceVersionList {
  items: ResourceVersion[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  currentVersionId: number;
  currentVersionNo: number;
  retention: { count: number; days: number };
  note?: string;
}

export interface ResourceVersionDiff {
  from?: ResourceVersion | null;
  to?: ResourceVersion | null;
  diff?: string;
  [key: string]: unknown;
}

export interface RuleFormat {
  id: string;
  label: string;
  ext: string;
  contentType: string;
  aggregate: boolean;
  description: string;
}

export interface AiUsageResponse {
  [key: string]: unknown;
}

export interface AiFetchModelsResult {
  ok: boolean;
  baseUrl: string;
  models: Array<{ id: string }>;
  count: number;
  emptyMessage?: string;
}
