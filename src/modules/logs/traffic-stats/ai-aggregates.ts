/*
 * AI 消耗「聚合」维度的归一与行组装（2026-12-01）。
 *
 * 输入是 ai-queries.js 的原始三元组分组行（target_id / slug / target_name）
 * 与当前 aggregates 表的 id/slug/name 目录。归一阶梯与渠道维度逐级对称
 * （01 §4.2，06-decision 裁决 1）：target_id 命中当前聚合 → id:<id>；
 * 未命中但 slug 命中 → 合并进同一 id:<id> 行（含停用/到期/无密钥聚合的
 * 404 行，避免同一聚合因不同版本写入 ID 或 slug 被拆成两行）；再未命中
 * 回退历史名 hist:<target_name>；三者全空归未归属，只计数不进行。
 *
 * 费用沿用 AI_COST_CLASS_EXPR 的同一分类结果组合四态（01 §4.3 判定表）：
 * known（有定额、无未知）/ partial（定额为下限）/ unknown（只有未知）/
 * none（无计费请求）；unbilled 与非计费行视同不存在，无回算路径。
 */

/* aggregates 目录行的 SQL 列形状。 */
interface AggregateCatalogRow {
  id?: unknown;
  slug?: unknown;
  name?: unknown;
}

/* ai-queries 聚合分组行的 SQL 列形状（金额/计数由 SQL 聚合得出）。 */
interface AiAggregateSqlRow {
  target_id?: unknown;
  slug?: unknown;
  target_name?: unknown;
  requests?: unknown;
  errors?: unknown;
  total_tokens?: unknown;
  last_at?: unknown;
  snapshot_cost?: unknown;
  snapshot_known_requests?: unknown;
  snapshot_invalid_requests?: unknown;
  snapshot_unknown_requests?: unknown;
  snapshot_no_key_requests?: unknown;
}

interface AggregateEntry {
  id: number;
  name: string;
}

interface AggregateMaps {
  byId: Map<number, AggregateEntry>;
  bySlug: Map<string, AggregateEntry>;
}

interface ResolvedAggregate {
  key: string;
  name: string;
  id: number | null;
}

interface AggregateGroup {
  aggregateKey: string;
  aggregate: string;
  aggregateId: number | null;
  requests: number;
  errors: number;
  totalTokens: number;
  snapshotCost: number;
  snapshotKnownRequests: number;
  snapshotInvalidRequests: number;
  snapshotUnknownRequests: number;
  snapshotNoKeyRequests: number;
  lastAt: string;
}

interface AggregateCostFields {
  estimatedCost: number | null;
  costStatus: string;
  costPartial: boolean;
  costEvaluatedRequests: number;
  costUnknownRequests: number;
}

interface AggregateStatsRow {
  aggregateKey: string;
  aggregate: string;
  aggregateId: number | null;
  requests: number;
  errors: number;
  totalTokens: number;
  estimatedCost: number | null;
  costStatus: string;
  costPartial: boolean;
  costEvaluatedRequests: number;
  costUnknownRequests: number;
  lastAt: string;
}

function aggregateCostFields(group: AggregateGroup): AggregateCostFields {
  const known = Number(group.snapshotKnownRequests) || 0;
  const unknown =
    (Number(group.snapshotInvalidRequests) || 0) +
    (Number(group.snapshotUnknownRequests) || 0) +
    (Number(group.snapshotNoKeyRequests) || 0);
  let estimatedCost: number | null = null;
  let costStatus: string;
  let costPartial = false;
  if (known > 0) {
    estimatedCost = Number(group.snapshotCost) || 0;
    costStatus = unknown > 0 ? 'partial' : 'known';
    costPartial = unknown > 0;
  } else if (unknown > 0) {
    costStatus = 'unknown';
  } else {
    costStatus = 'none';
  }
  return {
    estimatedCost,
    costStatus,
    costPartial,
    costEvaluatedRequests: known,
    costUnknownRequests: unknown,
  };
}

/* aggregates.slug 全表唯一，slug 映射不会撞到两个聚合。 */
export function buildAggregateMaps(
  aggregateRows: ReadonlyArray<AggregateCatalogRow>,
): AggregateMaps {
  const byId = new Map<number, AggregateEntry>();
  const bySlug = new Map<string, AggregateEntry>();
  for (const row of aggregateRows) {
    const entry: AggregateEntry = { id: Number(row.id), name: String(row.name || '').trim() };
    byId.set(entry.id, entry);
    const slug = String(row.slug || '').trim();
    if (slug) bySlug.set(slug, entry);
  }
  return { byId, bySlug };
}

/*
 * 单条原始分组的归属解析。id 命中优先；未命中逐级降级到 slug、历史名。
 * 返回 null 表示无法归属（聚合不存在或路径未解析的 404 行）。
 */
function resolveAggregate(maps: AggregateMaps, row: AiAggregateSqlRow): ResolvedAggregate | null {
  if (row.target_id != null) {
    const current = maps.byId.get(Number(row.target_id));
    if (current) return { key: `id:${current.id}`, name: current.name, id: current.id };
  }
  const slug = String(row.slug || '').trim();
  if (slug) {
    const current = maps.bySlug.get(slug);
    if (current) return { key: `id:${current.id}`, name: current.name, id: current.id };
  }
  const historical = String(row.target_name || '').trim();
  if (historical) return { key: `hist:${historical}`, name: historical, id: null };
  return null;
}

function emptyAggregateGroup(resolved: ResolvedAggregate): AggregateGroup {
  return {
    aggregateKey: resolved.key,
    aggregate: resolved.name,
    aggregateId: resolved.id,
    requests: 0,
    errors: 0,
    totalTokens: 0,
    snapshotCost: 0,
    snapshotKnownRequests: 0,
    snapshotInvalidRequests: 0,
    snapshotUnknownRequests: 0,
    snapshotNoKeyRequests: 0,
    lastAt: '',
  };
}

function addAggregateRow(group: AggregateGroup, row: AiAggregateSqlRow): void {
  group.requests += Number(row.requests) || 0;
  group.errors += Number(row.errors) || 0;
  group.totalTokens += Number(row.total_tokens) || 0;
  group.snapshotCost += Number(row.snapshot_cost) || 0;
  group.snapshotKnownRequests += Number(row.snapshot_known_requests) || 0;
  group.snapshotInvalidRequests += Number(row.snapshot_invalid_requests) || 0;
  group.snapshotUnknownRequests += Number(row.snapshot_unknown_requests) || 0;
  group.snapshotNoKeyRequests += Number(row.snapshot_no_key_requests) || 0;
  const lastAt = String(row.last_at || '');
  if (lastAt > group.lastAt) group.lastAt = lastAt;
}

function aggregateRow(group: AggregateGroup): AggregateStatsRow {
  return {
    aggregateKey: group.aggregateKey,
    aggregate: group.aggregate,
    aggregateId: group.aggregateId,
    requests: group.requests,
    errors: group.errors,
    totalTokens: group.totalTokens,
    ...aggregateCostFields(group),
    lastAt: group.lastAt,
  };
}

/*
 * 组装 ai.aggregates 与 ai.unattributedAggregateRequests。
 * 排序：requests 降序、次序聚合名 zh-CN localeCompare（渠道行先例）；不截断。
 */
export function buildAiAggregateStats(
  groupRows: ReadonlyArray<AiAggregateSqlRow>,
  maps: AggregateMaps,
): { aggregates: AggregateStatsRow[]; unattributedAggregateRequests: number } {
  const groups = new Map<string, AggregateGroup>();
  let unattributedAggregateRequests = 0;
  for (const row of groupRows) {
    const resolved = resolveAggregate(maps, row);
    if (!resolved) {
      unattributedAggregateRequests += Number(row.requests) || 0;
      continue;
    }
    let group = groups.get(resolved.key);
    if (!group) {
      group = emptyAggregateGroup(resolved);
      groups.set(resolved.key, group);
    }
    addAggregateRow(group, row);
  }
  const aggregates = [...groups.values()]
    .map(aggregateRow)
    .sort((a, b) => b.requests - a.requests || a.aggregate.localeCompare(b.aggregate, 'zh-CN'));
  return { aggregates, unattributedAggregateRequests };
}
