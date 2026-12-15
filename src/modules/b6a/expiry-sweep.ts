/*
 * 聚合/MCP 聚合到期扫描（非订阅聚合自动停用；订阅聚合保留启用并由公开链接返回到期占位订阅）。
 * 到期通知登记与派发仍在 expiry-notices；本模块只负责到期状态推进与审计。
 */
import { errText } from '../../infra/logger.js';
import { markAggregateExpiredPending } from './expiry-notices.js';
import { iso } from './tasks-support.js';
import type { PlatformDatabase, SqlRow } from '../../types/db.js';

export interface ExpirySweepContext {
  db: PlatformDatabase;
  log?: { warn: (message: string, fields?: Record<string, unknown>) => void } | null;
  services?: unknown;
}

type ExpireRow = SqlRow & {
  id: number;
  name?: string;
  slug?: string;
  expires_at?: string;
  kind?: string;
};

interface SweepServices {
  auditWriter?: { write?: (entry: Record<string, unknown>) => unknown };
  b5b?: { gateway?: { state?: { closeAll?: (reason: string) => unknown } } };
}

function servicesOf(ctx: ExpirySweepContext): SweepServices {
  return (ctx.services && typeof ctx.services === 'object' ? ctx.services : {}) as SweepServices;
}

function writeExpireAudit(ctx: ExpirySweepContext, table: string, row: ExpireRow): void {
  try {
    servicesOf(ctx).auditWriter?.write?.({
      action: table === 'aggregates' ? 'aggregate.expire' : 'mcp.aggregation_expire',
      targetType: table === 'aggregates' ? 'aggregate' : 'mcp_aggregation',
      targetId: Number(row.id),
      targetName: row.name || '',
      username: 'system',
      detail: {
        source: 'expiry',
        slug: row.slug || '',
        expiresAt: /^[0-9T:.+Z-]{1,40}$/.test(String(row.expires_at || ''))
          ? String(row.expires_at)
          : 'invalid',
      },
    });
  } catch {
    /* 审计失败不影响停用 */
  }
}

function markExpiredNotice(ctx: ExpirySweepContext, table: string, row: ExpireRow): boolean {
  try {
    return markAggregateExpiredPending({ db: ctx.db, table, row, log: ctx.log });
  } catch (err) {
    ctx.log?.warn?.('聚合到期通知登记异常', {
      id: Number(row.id),
      error: errText(err as { message?: unknown } | null | undefined),
    });
    return false;
  }
}

function expireRow(ctx: ExpirySweepContext, table: string, row: ExpireRow, now: number): void {
  const at = Date.parse(String(row.expires_at));
  if (!Number.isFinite(at) || at > now) return;
  // 订阅聚合到期不自动停用：公开链接改为返回占位订阅；仅首次登记通知/审计。
  if (table === 'aggregates' && row.kind === 'substore') {
    if (!markExpiredNotice(ctx, table, row)) return;
    writeExpireAudit(ctx, table, row);
    return;
  }
  const changed = ctx.db
    .prepare(`UPDATE ${table} SET enabled = 0, updated_at = ? WHERE id = ? AND enabled = 1`)
    .run(iso(now), Number(row.id));
  if (Number(changed.changes) !== 1) return;
  if (table === 'mcp_aggregations') {
    try {
      servicesOf(ctx).b5b?.gateway?.state?.closeAll?.('endpoint_disabled');
    } catch {
      /* 关闭在途流是尽力而为 */
    }
  }
  writeExpireAudit(ctx, table, row);
  // 停用成功后只登记「到期通知待发」；派发由 runAggregateExpiredNotices 每 tick
  // 限量 20 条完成，异常吞掉，不影响停用与审计（F-01）。
  markExpiredNotice(ctx, table, row);
}

export function expireAggregateRows(ctx: ExpirySweepContext, table: string, now: number): void {
  const columns =
    table === 'aggregates'
      ? 'id, name, slug, expires_at, kind'
      : "id, name, slug, expires_at, '' AS kind";
  const rows = ctx.db
    .prepare(
      `SELECT ${columns} FROM ${table} WHERE enabled = 1 AND expires_at IS NOT NULL AND expires_at <> ''`,
    )
    .all() as ExpireRow[];
  for (const row of rows) expireRow(ctx, table, row, now);
}
