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
}

export interface ResourceAi {
  protocol: AiProtocol | string;
  endpoints: AiEndpoint[];
  baseUrl: string;
  model: string;
  modelType: string;
  capabilities: string[];
  typeConfig: JsonObject;
  limits: AiLimits;
  auth: AiAuthMode | string;
  allowPrivate: boolean;
  thinkingPolicy: AiThinkingPolicy | string;
  hasKey: boolean;
  budget: AiBudget;
  keyStrategy: string;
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
  /** 非敏感密钥标记：由 sanitize 按本次响应 accessToken 是否非空写入，供缓存命中时识别。 */
  hasAccessToken?: boolean;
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
  publicPath: string;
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
