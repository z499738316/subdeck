/*
 * 聚合/订阅域 UI 类型适配：唯一来源是生成契约（`lib/contracts/generated.ts`）。
 * 手写契约类型已删除；这里只做“UI 需要的窄化”，不复制后端字段清单。
 * `config/stats/options/rulePolicies` 生成侧是 unknown，UI 统一按 JSON 对象读取。
 */
import type {
  AggregateListResponse,
  AggregateView,
  ResourceAi,
  ResourceSummary,
} from '@/lib/contracts/generated';

export type JsonObject = Record<string, unknown>;
export type AggregateKind = AggregateView['kind'];
export type RuleFormat = AggregateListResponse['meta']['formats'][number];
export type Resource = ResourceSummary;

/** AI 模型行：后端行结构必填 model/mappings/enabled/type，其余可选。 */
export type AiModelEntry = {
  model: string;
  mappings: string[];
  enabled: boolean;
  type: string;
  endpoints?: NonNullable<NonNullable<ResourceAi['models']>>[number]['endpoints'];
  pricing?: NonNullable<NonNullable<ResourceAi['models']>>[number]['pricing'];
  budget?: NonNullable<NonNullable<ResourceAi['models']>>[number]['budget'];
};

export type Aggregate = Omit<
  AggregateView,
  | 'config'
  | 'options'
  | 'rulePolicies'
  | 'stats'
  | 'expiresAt'
  | 'hasAccessToken'
  | 'ruleCount'
  | 'keyCount'
  | 'enabledKeyCount'
> & {
  /** 生成 schema 标必填，旧夹具/局部视图可能缺省；展示层按“未知/未启用”处理。 */
  expiresAt?: string | null;
  hasAccessToken?: boolean;
  /** 多密钥字段：旧视图缺省时退回 `hasAccessToken`（02 §2.2.2）。 */
  keyCount?: number;
  enabledKeyCount?: number;
  ruleCount?: number;
  config: JsonObject;
  options: JsonObject;
  rulePolicies: JsonObject;
  stats: JsonObject;
  /** @deprecated 3.0 无顶层缓存字段；读取 `cache?.cachedAt`。仅兼容旧测试夹具。 */
  cachedAt?: string;
  /** @deprecated 3.0 无顶层缓存字段；读取 `cache?.bytes`。仅兼容旧测试夹具。 */
  cachedBytes?: number;
};

export type AggregateDetail = Aggregate;

/** 内容快照条目：后端字段实际必填（生成 schema 标可选，UI 按展示契约收窄）。 */
export type AggregateContentCacheEntry = {
  formatId: string;
  bytes: number;
  cachedAt: string;
  lastFailedAt: string | null;
  lastError: string;
};

function asObject(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};
}

/** 列表/详情视图 → UI 类型；config/stats 等收窄为对象，不丢弃其他字段。 */
export function toAggregate(view: AggregateView): Aggregate {
  return {
    ...view,
    config: asObject(view.config),
    options: asObject(view.options),
    rulePolicies: asObject(view.rulePolicies),
    stats: asObject(view.stats),
  };
}
