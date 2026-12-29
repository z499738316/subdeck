/*
 * 对象变更史取证（Phase 3 批次 2，R20 / AC-09）：
 * 对象（资源 / 聚合 / 订阅 / 监控 / 主机 / MCP 服务器）的版本记录（仅编号 / 时间 / 来源 /
 * 操作者 / 字节数，不含版本正文与密文）与按对象精确过滤的审计轨迹（仅动作 / 时间 /
 * 目标名，不含 detail / 操作人 / IP / UA）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { subscriptionIdForName } from '../../b3b/subscription-id.js';
import { rangeWindowOf, type ReadingsRange } from '../outputs/windows.js';
import { safeLabel } from '../outputs/safe-text.js';

const RANGES: readonly string[] = ['1h', '24h', '7d', '30d'];
const DAY_MS = 24 * 60 * 60_000;

function rangeOf(value: unknown, fallback: ReadingsRange = '30d'): ReadingsRange {
  return typeof value === 'string' && RANGES.includes(value) ? (value as ReadingsRange) : fallback;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

interface AuditRow {
  created_at: unknown;
  action: unknown;
  target_type: unknown;
  target_id: unknown;
  target_name: unknown;
}

function auditView(rows: AuditRow[]): Array<{
  at: string;
  action: string;
  targetType: string;
  targetId: number;
  targetName: string;
}> {
  return rows.map((row) => ({
    at: safeLabel(row.created_at, 40),
    action: safeLabel(row.action, 80),
    targetType: safeLabel(row.target_type, 40),
    targetId: Number(row.target_id) || 0,
    targetName: safeLabel(row.target_name, 80),
  }));
}

function resolveSubscriptionForHistory(
  db: PlatformDatabase,
  subscriptionId: string,
): { name: string; displayName: string } | null {
  const states = db.prepare('SELECT name FROM subscription_states').all() as Array<{
    name: string;
  }>;
  const checks = db
    .prepare(
      'SELECT DISTINCT subscription_name AS name, display_name FROM subscription_checks ORDER BY id DESC',
    )
    .all() as Array<{ name: string; display_name: string }>;
  const display = new Map<string, string>();
  for (const row of checks)
    if (!display.has(row.name)) display.set(row.name, row.display_name || '');
  const names = new Set<string>([...states.map((r) => r.name), ...checks.map((r) => r.name)]);
  for (const name of names) {
    if (subscriptionIdForName(name) === subscriptionId) {
      return { name, displayName: display.get(name) || name };
    }
  }
  return null;
}

function emptyHistory(
  objectType: string,
  objectId: number,
  subscriptionId: string,
  note = '',
): Record<string, unknown> {
  return {
    objectType,
    objectId,
    subscriptionId,
    found: false,
    name: '',
    versions: [],
    auditEvents: [],
    truncated: false,
    retentionNote: note,
  };
}

function subscriptionHistory(
  db: PlatformDatabase,
  input: { subscriptionId: string; fromIso: string; toIso: string },
): Record<string, unknown> {
  if (!input.subscriptionId) return emptyHistory('subscription', 0, '');
  const resolved = resolveSubscriptionForHistory(db, input.subscriptionId);
  if (!resolved) return emptyHistory('subscription', 0, input.subscriptionId);
  const audits = db
    .prepare(
      `SELECT created_at, action, target_type, target_id, target_name FROM audit_logs
        WHERE target_type = 'subscription' AND created_at >= ? AND created_at < ?
          AND target_name IN (?, ?, ?)
        ORDER BY created_at DESC, id DESC LIMIT 51`,
    )
    .all(
      input.fromIso,
      input.toIso,
      resolved.name,
      resolved.displayName,
      input.subscriptionId,
    ) as unknown as AuditRow[];
  return {
    objectType: 'subscription',
    objectId: 0,
    subscriptionId: input.subscriptionId,
    found: true,
    name: safeLabel(resolved.displayName || resolved.name, 80),
    versions: [],
    auditEvents: auditView(audits.slice(0, 50)),
    truncated: audits.length > 50,
    retentionNote: '订阅没有版本历史表；按审计目标名精确过滤',
  };
}

function versionedHistory(
  db: PlatformDatabase,
  input: { objectType: 'resource' | 'aggregate'; objectId: number; fromIso: string; toIso: string },
): Record<string, unknown> {
  if (!Number.isInteger(input.objectId) || input.objectId < 1) {
    return emptyHistory(input.objectType, input.objectId, '');
  }
  const table = input.objectType === 'resource' ? 'resources' : 'aggregates';
  const row = db.prepare(`SELECT name FROM ${table} WHERE id = ?`).get(input.objectId) as
    { name: unknown } | undefined;
  if (!row) return emptyHistory(input.objectType, input.objectId, '');
  const versionTable = input.objectType === 'resource' ? 'resource_versions' : 'aggregate_versions';
  const fk = input.objectType === 'resource' ? 'resource_id' : 'aggregate_id';
  const versions = db
    .prepare(
      `SELECT version_no, created_at, source, actor, content_bytes
         FROM ${versionTable} WHERE ${fk} = ?
        ORDER BY version_no DESC LIMIT 51`,
    )
    .all(input.objectId) as Array<Record<string, unknown>>;
  const audits = db
    .prepare(
      `SELECT created_at, action, target_type, target_id, target_name FROM audit_logs
        WHERE target_type = ? AND target_id = ? AND created_at >= ? AND created_at < ?
        ORDER BY created_at DESC, id DESC LIMIT 51`,
    )
    .all(input.objectType, input.objectId, input.fromIso, input.toIso) as unknown as AuditRow[];
  return {
    objectType: input.objectType,
    objectId: input.objectId,
    subscriptionId: '',
    found: true,
    name: safeLabel(row.name, 80),
    versions: versions.slice(0, 50).map((item) => ({
      versionNo: Number(item.version_no) || 0,
      createdAt: safeLabel(item.created_at, 40),
      source: safeLabel(item.source, 40),
      actor: safeLabel(item.actor, 80),
      contentBytes: Number(item.content_bytes) || 0,
    })),
    auditEvents: auditView(audits.slice(0, 50)),
    truncated: versions.length > 50 || audits.length > 50,
    retentionNote: '',
  };
}

const PLAIN_AUDIT_TARGET: Readonly<Record<string, { table: string; auditType: string }>> =
  Object.freeze({
    monitor: { table: 'service_monitors', auditType: 'monitor' },
    host: { table: 'hosts', auditType: 'host' },
    mcp_server: { table: 'mcp_servers', auditType: 'mcp' },
  });

function plainHistory(
  db: PlatformDatabase,
  input: { objectType: string; objectId: number; fromIso: string; toIso: string },
): Record<string, unknown> {
  const mapping = PLAIN_AUDIT_TARGET[input.objectType];
  if (!mapping) return emptyHistory(input.objectType, input.objectId, '');
  if (!Number.isInteger(input.objectId) || input.objectId < 1) {
    return emptyHistory(input.objectType, input.objectId, '');
  }
  const row = db.prepare(`SELECT name FROM ${mapping.table} WHERE id = ?`).get(input.objectId) as
    { name: unknown } | undefined;
  if (!row) return emptyHistory(input.objectType, input.objectId, '');
  const audits = db
    .prepare(
      `SELECT created_at, action, target_type, target_id, target_name FROM audit_logs
        WHERE target_type = ? AND target_id = ? AND created_at >= ? AND created_at < ?
        ORDER BY created_at DESC, id DESC LIMIT 51`,
    )
    .all(mapping.auditType, input.objectId, input.fromIso, input.toIso) as unknown as AuditRow[];
  return {
    objectType: input.objectType,
    objectId: input.objectId,
    subscriptionId: '',
    found: true,
    name: safeLabel(row.name, 80),
    versions: [],
    auditEvents: auditView(audits.slice(0, 50)),
    truncated: audits.length > 50,
    retentionNote: '',
  };
}

/** 对象变更史（版本记录 + 按对象过滤的审计轨迹）。 */
export function getObjectHistory(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
): Record<string, unknown> {
  const objectType = String(args.objectType ?? '');
  const objectId = typeof args.objectId === 'number' ? args.objectId : 0;
  const subscriptionId = typeof args.subscriptionId === 'string' ? args.subscriptionId : '';
  const range = rangeOf(args.range);
  const { fromMs, toMs } = rangeWindowOf(range, now);
  const fromIso = iso(fromMs);
  const toIso = iso(toMs);
  if (objectType === 'subscription')
    return subscriptionHistory(db, { subscriptionId, fromIso, toIso });
  if (objectType === 'resource' || objectType === 'aggregate') {
    return versionedHistory(db, { objectType, objectId, fromIso, toIso });
  }
  return plainHistory(db, { objectType, objectId, fromIso, toIso });
}

export { DAY_MS };
