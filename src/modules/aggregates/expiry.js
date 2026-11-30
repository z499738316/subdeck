/*
 * 聚合到期兜底（2.6.6 功能批，AC-04 / R6）。
 *
 * 请求时判定（getPublicAggregate / profile / AI / MCP）不依赖本任务；这里只保证
 * 「无人访问也在 60 秒内把开关改写为关」。间隔 15s，启动时先跑一次。
 * 自动停用写独立审计动作（detail.source='expiry'），不复用人工 aggregate.disable。
 */
import { disableExpiredAggregateRow, listEnabledExpiringAggregateRows } from '../../db.js';
import { recordAuditLog } from '../../logs.js';
import { isAggregateExpired } from '../../shared/aggregate-expiry.js';
import { errText, moduleLogger } from '../../infra/logger.js';

const LOG_MODULE = 'aggregate-expiry';
const DEFAULT_INTERVAL_MS = 15_000;

const SWEEP_TARGETS = Object.freeze([
  {
    table: 'aggregates',
    action: 'aggregate.expire',
    targetType: 'aggregate',
  },
  {
    table: 'mcp_aggregations',
    action: 'mcp.aggregation_expire',
    targetType: 'mcp_aggregation',
  },
]);

function sweepTable({ table, action, targetType }, now) {
  const rows = listEnabledExpiringAggregateRows(table);
  const changed = [];
  for (const row of rows) {
    if (!isAggregateExpired(row.expires_at, now)) continue;
    const result = disableExpiredAggregateRow(table, row.id, new Date(now).toISOString());
    if (Number(result.changes) !== 1) continue;
    changed.push(row);
    recordAuditLog({
      action,
      targetType,
      targetId: Number(row.id),
      targetName: row.name || '',
      username: 'system',
      detail: { source: 'expiry', slug: row.slug || '', expiresAt: row.expires_at },
    });
  }
  return changed.length;
}

/** 扫描普通聚合与 MCP 聚合，把已到期的启用行改写为关；返回改写行数。 */
export function sweepAggregateExpiry(now = Date.now()) {
  let total = 0;
  for (const target of SWEEP_TARGETS) {
    total += sweepTable(target, now);
  }
  return total;
}

/**
 * 启动兜底 + 定时兜底。非重入、异常吸收、定时器 unref；
 * 任务失败不影响请求时判定（请求路径各自独立判定）。
 */
export function startAggregateExpirySweeper({
  intervalMs = DEFAULT_INTERVAL_MS,
  now = () => Date.now(),
  logger,
} = {}) {
  let running = false;
  const log = moduleLogger(LOG_MODULE, logger);
  const tick = () => {
    if (running) return;
    running = true;
    try {
      const changed = sweepAggregateExpiry(now());
      if (changed > 0) log.info('聚合到期自动停用完成', { changed });
    } catch (err) {
      log.error('聚合到期自动停用失败', { error: errText(err) });
    } finally {
      running = false;
    }
  };
  tick();
  const timer = setInterval(tick, Math.max(1000, Number(intervalMs) || DEFAULT_INTERVAL_MS));
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}
