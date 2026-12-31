/*
 * analyze_ai_usage 的数据读取（Phase 4 批 4）：只读计数表显式列聚合，不读敏感列。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { round6 } from './copy.js';
import { agentNames, aggregateNames, fallbackNameOf, modelDisplayNames } from './names.js';
import type { AnalyzeWindow } from './windows.js';

export interface CounterRow {
  scope_type?: unknown;
  scope_id?: unknown;
  period_key?: unknown;
  requests?: unknown;
  billable_requests?: unknown;
  tokens_in?: unknown;
  tokens_out?: unknown;
  cost?: unknown;
  cost_unknown?: unknown;
  estimated_requests?: unknown;
}

export interface CounterTotals {
  tokensIn: number;
  tokensOut: number;
  requests: number;
  billableRequests: number;
  cost: number;
  costUnknown: number;
  estimatedRequests: number;
}

export interface Sums {
  requests: number;
  billableRequests: number;
  tokensIn: number;
  tokensOut: number;
  cost: number;
  costUnknown: number;
  estimatedRequests: number;
}

export interface CompositionResult {
  byModel: Array<{ name: string; requests: number; tokens: number; cost: number }>;
  byAggregate: Array<{ id: number; name: string; requests: number; tokens: number; cost: number }>;
  byRole: Array<{
    id: number;
    name: string;
    requests: number;
    tokensIn: number;
    tokensOut: number;
  }>;
  aggregateCosts: Array<{ id: number; cost: number }>;
}

export function counterN(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function emptySums(): Sums {
  return {
    requests: 0,
    billableRequests: 0,
    tokensIn: 0,
    tokensOut: 0,
    cost: 0,
    costUnknown: 0,
    estimatedRequests: 0,
  };
}

export function addSums(target: Sums, row: CounterRow): void {
  target.requests += counterN(row.requests);
  target.billableRequests += counterN(row.billable_requests);
  target.tokensIn += counterN(row.tokens_in);
  target.tokensOut += counterN(row.tokens_out);
  target.cost += counterN(row.cost);
  target.costUnknown += counterN(row.cost_unknown);
  target.estimatedRequests += counterN(row.estimated_requests);
}

export function sumScope(
  db: PlatformDatabase,
  scopeType: string,
  window: AnalyzeWindow,
  scopeId?: number,
): Sums {
  const filter = scopeId === undefined ? '' : ' AND scope_id = ?';
  const params: Array<string | number> = [scopeType, window.startKey, window.endKey];
  if (scopeId !== undefined) params.push(scopeId);
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(requests), 0) AS requests,
              COALESCE(SUM(billable_requests), 0) AS billable_requests,
              COALESCE(SUM(tokens_in), 0) AS tokens_in,
              COALESCE(SUM(tokens_out), 0) AS tokens_out,
              COALESCE(SUM(cost), 0) AS cost,
              COALESCE(SUM(cost_unknown), 0) AS cost_unknown,
              COALESCE(SUM(estimated_requests), 0) AS estimated_requests
         FROM ai_usage_counters
        WHERE scope_type = ? AND period_type = 'day'
          AND period_key >= ? AND period_key <= ?${filter}`,
    )
    .get(...params) as CounterRow;
  const sums = emptySums();
  addSums(sums, row);
  return sums;
}

export function readTrend(
  db: PlatformDatabase,
  window: AnalyzeWindow,
  aggregateId?: number,
): Array<{ day: string; requests: number; tokensIn: number; tokensOut: number; cost: number }> {
  const rows: CounterRow[] = [];
  const aggregateFilter = aggregateId === undefined ? '' : ' AND scope_id = ?';
  const params: Array<string | number> = [window.startKey, window.endKey];
  if (aggregateId !== undefined) params.push(aggregateId);
  rows.push(
    ...(db
      .prepare(
        `SELECT period_key AS period_key, SUM(requests) AS requests,
                SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out, SUM(cost) AS cost
           FROM ai_usage_counters
          WHERE scope_type = 'aggregate' AND period_type = 'day'
            AND period_key >= ? AND period_key <= ?${aggregateFilter}
          GROUP BY period_key`,
      )
      .all(...params) as CounterRow[]),
  );
  if (aggregateId === undefined) {
    rows.push(
      ...(db
        .prepare(
          `SELECT period_key AS period_key, SUM(requests) AS requests,
                  SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out, SUM(cost) AS cost
             FROM ai_usage_counters
            WHERE scope_type = 'workbench' AND period_type = 'day'
              AND period_key >= ? AND period_key <= ?
            GROUP BY period_key`,
        )
        .all(window.startKey, window.endKey) as CounterRow[]),
    );
  }
  const byDay = new Map<
    string,
    { day: string; requests: number; tokensIn: number; tokensOut: number; cost: number }
  >();
  for (const row of rows) {
    const day = String(row.period_key ?? '');
    if (!day) continue;
    const bucket = byDay.get(day) ?? { day, requests: 0, tokensIn: 0, tokensOut: 0, cost: 0 };
    bucket.requests += counterN(row.requests);
    bucket.tokensIn += counterN(row.tokens_in);
    bucket.tokensOut += counterN(row.tokens_out);
    bucket.cost += counterN(row.cost);
    byDay.set(day, bucket);
  }
  return [...byDay.values()]
    .map((item) => ({ ...item, cost: round6(item.cost) }))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

function nameSort<T extends { name: string }>(a: T, b: T): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

export function readByAggregate(
  db: PlatformDatabase,
  window: AnalyzeWindow,
  aggregateId?: number,
): { items: CompositionResult['byAggregate']; costs: Array<{ id: number; cost: number }> } {
  const filter = aggregateId === undefined ? '' : ' AND scope_id = ?';
  const params: Array<string | number> = [window.startKey, window.endKey];
  if (aggregateId !== undefined) params.push(aggregateId);
  const rows = db
    .prepare(
      `SELECT scope_id AS id, SUM(requests) AS requests,
              SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out, SUM(cost) AS cost
         FROM ai_usage_counters
        WHERE scope_type = 'aggregate' AND period_type = 'day'
          AND period_key >= ? AND period_key <= ?${filter}
        GROUP BY scope_id`,
    )
    .all(...params) as Array<Record<string, unknown>>;
  const names = aggregateNames(
    db,
    rows.map((row) => counterN(row.id)),
  );
  const mapped = rows.map((row) => {
    const id = counterN(row.id);
    return {
      id,
      name: names.get(id) || fallbackNameOf(id),
      requests: counterN(row.requests),
      tokens: counterN(row.tokens_in) + counterN(row.tokens_out),
      cost: round6(counterN(row.cost)),
    };
  });
  const costs = mapped.map((item) => ({ id: item.id, cost: item.cost }));
  const items = [...mapped].sort((a, b) => b.cost - a.cost || nameSort(a, b)).slice(0, 10);
  return { items, costs };
}

export function readByModel(
  db: PlatformDatabase,
  window: AnalyzeWindow,
  resourceIds: number[] | null,
): CompositionResult['byModel'] {
  const rows = db
    .prepare(
      `SELECT scope_id AS id, SUM(requests) AS requests,
              SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out, SUM(cost) AS cost
         FROM ai_usage_counters
        WHERE scope_type = 'model' AND period_type = 'day'
          AND period_key >= ? AND period_key <= ?
        GROUP BY scope_id`,
    )
    .all(window.startKey, window.endKey) as Array<Record<string, unknown>>;
  const allowed = resourceIds === null ? null : new Set(resourceIds);
  const filtered = rows.filter((row) => allowed === null || allowed.has(counterN(row.id)));
  const names = modelDisplayNames(
    db,
    filtered.map((row) => counterN(row.id)),
  );
  return filtered
    .map((row) => {
      const id = counterN(row.id);
      return {
        name: names.get(id) || fallbackNameOf(id),
        requests: counterN(row.requests),
        tokens: counterN(row.tokens_in) + counterN(row.tokens_out),
        cost: round6(counterN(row.cost)),
      };
    })
    .sort((a, b) => b.cost - a.cost || nameSort(a, b))
    .slice(0, 10);
}

export function readByRole(
  db: PlatformDatabase,
  window: AnalyzeWindow,
  filtered: boolean,
): CompositionResult['byRole'] {
  if (filtered) return [];
  const rows = db
    .prepare(
      `SELECT scope_id AS id, SUM(requests) AS requests,
              SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out
         FROM ai_usage_counters
        WHERE scope_type = 'workbench' AND period_type = 'day'
          AND period_key >= ? AND period_key <= ?
        GROUP BY scope_id`,
    )
    .all(window.startKey, window.endKey) as Array<Record<string, unknown>>;
  const names = agentNames(
    db,
    rows.map((row) => counterN(row.id)),
  );
  return rows
    .map((row) => {
      const id = counterN(row.id);
      return {
        id,
        name: names.get(id) || fallbackNameOf(id),
        requests: counterN(row.requests),
        tokensIn: counterN(row.tokens_in),
        tokensOut: counterN(row.tokens_out),
      };
    })
    .sort((a, b) => b.tokensIn + b.tokensOut - (a.tokensIn + a.tokensOut) || nameSort(a, b))
    .slice(0, 10);
}

export function countersDaysOf(
  db: PlatformDatabase,
  window: AnalyzeWindow,
  aggregateId?: number,
): number {
  const filtered = aggregateId !== undefined;
  const scopes = filtered ? "scope_type = 'aggregate'" : "scope_type IN ('aggregate', 'workbench')";
  const params: Array<string | number> = [window.startKey, window.endKey];
  if (filtered) params.push(aggregateId);
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT period_key) AS n FROM ai_usage_counters
        WHERE ${scopes} AND period_type = 'day' AND period_key >= ? AND period_key <= ?
        ${filtered ? 'AND scope_id = ?' : ''}`,
    )
    .get(...params) as { n?: unknown };
  return counterN(row?.n);
}
