import type { AggregateKind, JsonObject } from './common';
import type { RuleFormat } from './resources';

export interface Aggregate {
  id: number;
  slug: string;
  name: string;
  kind: AggregateKind;
  collection: string;
  config: JsonObject;
  ruleIds: number[];
  rulePolicies: JsonObject;
  options: JsonObject;
  enabled: boolean;
  hidden: boolean;
  /** 有效期绝对时刻（ISO）；null = 永久。判定以服务端时间为准，前端只做展示。 */
  expiresAt?: string | null;
  revision: number;
  cachedAt: string;
  createdAt: string;
  updatedAt: string;
  subscriptions: string[];
  publicPath: string;
  stats: JsonObject;
  ruleCount?: number;
  cachedBytes?: number;
}

export interface AggregateContentCacheEntry {
  formatId: string;
  /** UTF-8 字节数。 */
  bytes: number;
  cachedAt: string;
  lastFailedAt: string | null;
  /** 后端已脱敏的类别摘要（≤1000）；无错误为空串。 */
  lastError: string;
}

export interface AggregateDetail extends Aggregate {
  members?: JsonObject[];
  preview?: string;
  /** 仅订阅聚合详情返回；列表省略。不含正文与签名。 */
  contentCache?: AggregateContentCacheEntry[];
}

export interface AggregateListResponse {
  items: Aggregate[];
  formats: RuleFormat[];
}

export interface AggregateResponse {
  aggregate: AggregateDetail;
  warnings?: string[];
}

export interface SubStoreOverview {
  configured: boolean;
  reachable: boolean;
  collections: string[];
  subscriptions: JsonObject[];
  error: string;
}

export interface SubStoreSubscription {
  name: string;
  displayName?: string;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface SubscriptionCheckItem {
  name: string;
  status?: string;
  [key: string]: unknown;
}

export interface SubscriptionChecks {
  engineReady: boolean;
  items: SubscriptionCheckItem[];
  summary: {
    total: number;
    ok: number;
    failed: number;
    unknown: number;
    local: number;
    attention: number;
    flowWarn: number;
    expireWarn: number;
    never: number;
    configChanged: number;
    running: number;
  };
  lastCheckedAt: string;
  settings: JsonObject;
  auto: JsonObject;
  runAllLimit: JsonObject;
  activeRun: JsonObject | null;
  generatedAt: string;
}

export interface BookSourceChecks {
  summary: JsonObject;
  items: JsonObject[];
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
  collections: JsonObject[];
  activeRun: JsonObject | null;
  rateLimit: JsonObject;
  limits: JsonObject;
}

export interface TvboxChecksSummary {
  summary: JsonObject;
}
