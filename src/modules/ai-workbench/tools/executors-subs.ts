/*
 * 只读执行器（本地订阅登记，Phase 1 批次 2，T7-02 / F22 / 取舍 4）：
 * - 纯读本地表：subscription_states（登记与启停）、subscription_access_tokens
 *   （只取「是否配置令牌」布尔，绝不读密文列）、subscription_checks（最近体检）；
 * - 绝不调用 overview 汇总入口 / 对账清理 / 订阅引擎，零出站零对账；
 * - id 为引擎名称派生的不可变 id（subscriptionIdForName），get 按本地名称集合反解。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { resolveSubscriptionName, subscriptionIdForName } from '../../b3b/subscription-id.js';
import { NOT_FOUND_RESULT } from './support.js';
import type { ToolExecutor } from './executors-data.js';

const LOCAL_SUBSCRIPTION_LIMIT = 100;
const SUBSCRIPTION_CHECK_LIMIT = 5;
const CHECK_COLUMNS = 'status, error_kind, checked_at';

function subscriptionTokenNames(db: PlatformDatabase): Set<string> {
  const rows = db.prepare('SELECT name FROM subscription_access_tokens').all() as Array<
    Record<string, unknown>
  >;
  return new Set(rows.map((row) => String(row.name ?? '')));
}

function checkItem(row: Record<string, unknown>): Record<string, unknown> {
  return {
    status: String(row.status ?? ''),
    checkedAt: String(row.checked_at ?? ''),
    errorKind: String(row.error_kind ?? ''),
  };
}

function lastChecksOf(db: PlatformDatabase, name: string, limit: number): unknown {
  const rows = db
    .prepare(
      `SELECT ${CHECK_COLUMNS} FROM subscription_checks WHERE subscription_name = ? ORDER BY id DESC LIMIT ?`,
    )
    .all(name, limit) as Array<Record<string, unknown>>;
  if (limit === 1) return rows.length ? checkItem(rows[0]) : null;
  return rows.map(checkItem);
}

function localNames(db: PlatformDatabase): string[] {
  const rows = db.prepare('SELECT name FROM subscription_states').all() as Array<
    Record<string, unknown>
  >;
  return rows.map((row) => String(row.name ?? ''));
}

function subscriptionItem(
  db: PlatformDatabase,
  row: Record<string, unknown>,
  tokens: Set<string>,
): Record<string, unknown> {
  const name = String(row.name ?? '');
  return {
    id: subscriptionIdForName(name),
    name,
    enabled: Number(row.enabled) === 1,
    updatedAt: String(row.updated_at ?? ''),
    hasAccessToken: tokens.has(name),
    lastCheck: lastChecksOf(db, name, 1),
  };
}

function createListSubscriptions(db: PlatformDatabase): ToolExecutor {
  return () => {
    const tokens = subscriptionTokenNames(db);
    const rows = db
      .prepare('SELECT name, enabled, updated_at FROM subscription_states ORDER BY name LIMIT ?')
      .all(LOCAL_SUBSCRIPTION_LIMIT + 1) as Array<Record<string, unknown>>;
    return {
      items: rows
        .slice(0, LOCAL_SUBSCRIPTION_LIMIT)
        .map((row) => subscriptionItem(db, row, tokens)),
      truncated: rows.length > LOCAL_SUBSCRIPTION_LIMIT,
    };
  };
}

function createGetSubscription(db: PlatformDatabase): ToolExecutor {
  return (args) => {
    const wantedId = String(args.id ?? '');
    const name = resolveSubscriptionName(wantedId, localNames(db));
    if (!name) return NOT_FOUND_RESULT;
    return getSubscriptionDetail(db, name, wantedId);
  };
}

function getSubscriptionDetail(
  db: PlatformDatabase,
  name: string,
  id: string,
): Record<string, unknown> {
  const row = db
    .prepare('SELECT name, enabled, updated_at FROM subscription_states WHERE name = ?')
    .get(name) as Record<string, unknown> | undefined;
  return {
    found: true,
    id,
    name,
    enabled: Number(row?.enabled) === 1,
    updatedAt: String(row?.updated_at ?? ''),
    hasAccessToken: subscriptionTokenNames(db).has(name),
    checks: lastChecksOf(db, name, SUBSCRIPTION_CHECK_LIMIT),
  };
}

/** 本地订阅登记执行器集合（list_subscriptions / get_subscription）。 */
export function createSubscriptionExecutors(db: PlatformDatabase): {
  list_subscriptions: ToolExecutor;
  get_subscription: ToolExecutor;
} {
  return {
    list_subscriptions: createListSubscriptions(db),
    get_subscription: createGetSubscription(db),
  };
}
