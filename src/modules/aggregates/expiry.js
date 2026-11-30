/*
 * 聚合到期兜底（2.6.6 功能批，AC-04 / R6）。
 *
 * 请求时判定（getPublicAggregate / profile / AI / MCP）不依赖本任务；这里只保证
 * 「无人访问也在 60 秒内把开关改写为关」。间隔 15s，启动时先跑一次。
 * 自动停用写独立审计动作（detail.source='expiry'），不复用人工 aggregate.disable。
 */
import { disableExpiredAggregateRow, listEnabledExpiringAggregateRows } from '../../db.js';
import { recordAuditLog } from '../../logs.js';
import { expiryAuditValue, isAggregateExpired } from '../../shared/aggregate-expiry.js';
import { errText, moduleLogger } from '../../infra/logger.js';

const LOG_MODULE = 'aggregate-expiry';
const DEFAULT_INTERVAL_MS = 15_000;

// 由组装根 server.js 注入（infra/aggregates 不反向依赖 mcp/gateway）。
let mcpAggregationExpiredHook = null;

/** 装配 MCP 在途流关闭回调；由 server.js 在启动前调用。 */
export function configureAggregateExpiryHooks({ onMcpAggregationExpired } = {}) {
  mcpAggregationExpiredHook =
    typeof onMcpAggregationExpired === 'function' ? onMcpAggregationExpired : null;
}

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

function notifyMcpExpired(hook, row) {
  if (typeof hook !== 'function') return;
  try {
    hook(Number(row.id));
  } catch {
    /* 关闭在途流出错不影响已完成的停用与审计（06 裁决 1 的流关闭是尽力而为） */
  }
}

function sweepTable({ table, action, targetType }, now, hook) {
  const rows = listEnabledExpiringAggregateRows(table);
  const changed = [];
  for (const row of rows) {
    if (!isAggregateExpired(row.expires_at, now)) continue;
    const result = disableExpiredAggregateRow(table, row.id, new Date(now).toISOString());
    if (Number(result.changes) !== 1) continue;
    changed.push(row);
    if (table === 'mcp_aggregations') notifyMcpExpired(hook, row);
    recordAuditLog({
      action,
      targetType,
      targetId: Number(row.id),
      targetName: row.name || '',
      username: 'system',
      // 审计不原样回显库内到期值：非法/超长值记为 invalid。
      detail: {
        source: 'expiry',
        slug: row.slug || '',
        expiresAt: expiryAuditValue(row.expires_at),
      },
    });
  }
  return changed.length;
}

/** 扫描普通聚合与 MCP 聚合，把已到期的启用行改写为关；返回改写行数。 */
export function sweepAggregateExpiry(
  now = Date.now(),
  { onMcpAggregationExpired = mcpAggregationExpiredHook } = {},
) {
  let total = 0;
  for (const target of SWEEP_TARGETS) {
    total += sweepTable(target, now, onMcpAggregationExpired);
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
