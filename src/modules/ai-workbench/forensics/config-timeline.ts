/*
 * 配置变更时间线 `get_config_changes`（Phase 4 批 1，R-08 / R-09 / AC-04）：
 * - 只读本地 audit_logs；窗口枚举 1h/24h/7d/30d（缺省 24h = 昨天）；时间倒序；
 * - 动作按「配置变更类」包含式白名单过滤（运行、调用、投递、心跳、体检、登录类不在内）；
 * - 只投影 created_at/action/target_type/target_id/target_name/username 与 detail 的
 *   via/proposal 两个标量；不带 IP、UA、detail 原文；来源仅当 via='ai_proposal' 且
 *   proposal 形如 PB-\\d{6} 时标为 ai_proposal；
 * - 凭据类动作（PAT）仅保留时间与动作（不输出名称/编号/用户名/来源）；
 * - 查询走既有 created_at 索引 + LIMIT 51（无新索引、无无界扫描）；用户名如实显示。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { rangeWindowOf, type ReadingsRange } from '../outputs/windows.js';
import { stripControlChars } from '../../../shared/version-redaction.js';
import { resolveSubscriptionName } from './shared.js';
import { ToolDispatchError } from '../tools/types.js';
import { OUTPUT_AUDIT_ACTIONS } from '../outputs/audit.js';
import { TRIGGER_AUDIT_ACTIONS } from '../triggers/audit.js';

const RANGES: readonly string[] = ['1h', '24h', '7d', '30d'];
export const TIMELINE_EVENT_LIMIT = 50;
const PROPOSAL_PATTERN = /^PB-\d{6}$/;
const RETENTION_NOTE = '审计记录保留 365 天；时间线只含配置变更类动作，不含运行、调用与登录记录';
const PAT_ACTIONS: readonly string[] = Object.freeze(['pat.create', 'pat.revoke', 'pat.purge']);

/** 配置变更类动作包含式白名单（由审计动作常量派生；测试冻结）。 */
export const CONFIG_CHANGE_ACTIONS: readonly string[] = Object.freeze([
  'aggregate.ai_budget_update',
  'aggregate.create',
  'aggregate.delete',
  'aggregate.disable',
  'aggregate.enable',
  'aggregate.expire',
  'aggregate.prepare_links',
  'aggregate.update',
  'aggregate.version_restore',
  'ai.capability.updated',
  'ai.config.updated',
  'backup.config_update',
  'host.auto_update',
  'host.create',
  'host.delete',
  'host.update',
  'maintenance.create',
  'maintenance.delete',
  'maintenance.end',
  'maintenance.update',
  'mcp.aggregation_create',
  'mcp.aggregation_delete',
  'mcp.aggregation_expire',
  'mcp.aggregation_update',
  'mcp.aggregation_version_restore',
  'mcp.builtin_toggle',
  'mcp.create',
  'mcp.delete',
  'mcp.member_create',
  'mcp.member_delete',
  'mcp.member_update',
  'mcp.tools_update',
  'mcp.update',
  'monitor.create',
  'monitor.delete',
  'monitor.enabled',
  'monitor.update',
  'notification.create',
  'notification.delete',
  'notification.disable',
  'notification.enable',
  'notification.update',
  'pat.create',
  'pat.purge',
  'pat.revoke',
  'plugin_host.auto_update',
  'plugin_host.config_update',
  'plugin_host.disable',
  'plugin_host.display_name_update',
  'plugin_host.enable',
  'plugin_host.install',
  'plugin_host.settings_update',
  'plugin_host.uninstall',
  'resource.create',
  'resource.delete',
  'resource.duplicate',
  `resource.import`,
  'resource.restore',
  'resource.sync',
  'resource.update',
  'settings.update',
  'status_event.create',
  'status_event.delete',
  'status_event.progress',
  'status_event.update',
  'subscription.create',
  'subscription.delete',
  'subscription.disable',
  'subscription.enable',
  'subscription.update',
  // 产出 / 触发器配置类动作从各自常量派生（不复制字面量，单一事实来源）。
  OUTPUT_AUDIT_ACTIONS.created,
  OUTPUT_AUDIT_ACTIONS.updated,
  OUTPUT_AUDIT_ACTIONS.deleted,
  OUTPUT_AUDIT_ACTIONS.enabled,
  OUTPUT_AUDIT_ACTIONS.disabled,
  OUTPUT_AUDIT_ACTIONS.bootstrapDisabled,
  TRIGGER_AUDIT_ACTIONS.created,
  TRIGGER_AUDIT_ACTIONS.updated,
  TRIGGER_AUDIT_ACTIONS.deleted,
  TRIGGER_AUDIT_ACTIONS.enabled,
  TRIGGER_AUDIT_ACTIONS.disabled,
]);

/** 过滤对象类型 → audit_logs.target_type 集合（PAT 不作为过滤类型）。 */
export const CONFIG_CHANGE_TARGET_TYPES: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    resource: ['resource'],
    aggregate: ['aggregate'],
    subscription: ['subscription'],
    monitor: ['monitor'],
    host: ['host'],
    mcp_server: ['mcp'],
    trigger: ['ai_workbench_trigger'],
    output: ['ai_workbench_output'],
    notification_channel: ['notification_channel'],
    mcp_aggregation: ['mcp_aggregation'],
    status_event: ['status_event'],
    maintenance_window: ['maintenance_window'],
    settings: ['settings'],
    plugin: ['plugin'],
    ai_capability: ['ai_capability'],
  });

interface TimelineScope {
  range: ReadingsRange;
  fromMs: number;
  toMs: number;
  where: string;
  params: Array<string | number>;
}

interface TimelineRow {
  created_at: unknown;
  action: unknown;
  target_type: unknown;
  target_id: unknown;
  target_name: unknown;
  username: unknown;
  via: unknown;
  proposal: unknown;
}

function rangeOf(value: unknown): ReadingsRange {
  return typeof value === 'string' && RANGES.includes(value) ? (value as ReadingsRange) : '24h';
}

function validateObjectSelector(
  args: Record<string, unknown>,
): { targetTypes: readonly string[]; targetId?: number; subscriptionNames?: string[] } | null {
  const objectType = args.objectType;
  const objectId = args.objectId;
  const subscriptionId = args.subscriptionId;
  if (objectType === undefined) {
    if (objectId !== undefined || subscriptionId !== undefined) {
      throw new ToolDispatchError('invalid_args', '提供编号时须同时提供 objectType');
    }
    return null;
  }
  if (typeof objectType !== 'string' || !Object.hasOwn(CONFIG_CHANGE_TARGET_TYPES, objectType)) {
    throw new ToolDispatchError('invalid_args', '对象类型不在可选值范围内');
  }
  const targetTypes = CONFIG_CHANGE_TARGET_TYPES[objectType];
  if (objectType === 'subscription') {
    if (typeof subscriptionId !== 'string' || subscriptionId === '') {
      throw new ToolDispatchError('invalid_args', '订阅对象须提供 subscriptionId');
    }
    if (objectId !== undefined)
      throw new ToolDispatchError('invalid_args', '订阅对象不使用 objectId');
    return { targetTypes, subscriptionNames: [subscriptionId] };
  }
  if (typeof objectId !== 'number' || !Number.isSafeInteger(objectId) || objectId < 1) {
    throw new ToolDispatchError('invalid_args', '该对象类型须提供 objectId');
  }
  if (subscriptionId !== undefined) {
    throw new ToolDispatchError('invalid_args', 'subscriptionId 仅用于订阅对象');
  }
  return { targetTypes, targetId: objectId };
}

function subscriptionScope(
  db: PlatformDatabase,
  objectType: string,
  subscriptionId: string,
): { targetTypes: readonly string[]; subscriptionNames: string[] } {
  const resolved = resolveSubscriptionName(db, subscriptionId);
  if (!resolved)
    return { targetTypes: CONFIG_CHANGE_TARGET_TYPES[objectType], subscriptionNames: [] };
  return {
    targetTypes: CONFIG_CHANGE_TARGET_TYPES[objectType],
    subscriptionNames: [resolved.name, resolved.displayName, subscriptionId].filter(Boolean),
  };
}

function buildScope(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
): TimelineScope {
  const selector = validateObjectSelector(args);
  const range = rangeOf(args.range);
  const { fromMs, toMs } = rangeWindowOf(range, now);
  const fromIso = new Date(fromMs).toISOString();
  const toIso = new Date(toMs).toISOString();
  const params: Array<string | number> = [fromIso, toIso, ...CONFIG_CHANGE_ACTIONS];
  const clauses = [
    `created_at >= ? AND created_at < ?`,
    `action IN (${CONFIG_CHANGE_ACTIONS.map(() => '?').join(', ')})`,
  ];
  if (selector) {
    let names = selector.subscriptionNames ?? [];
    if (typeof args.subscriptionId === 'string' && args.objectType === 'subscription') {
      names = subscriptionScope(db, 'subscription', args.subscriptionId).subscriptionNames;
    }
    if (names.length === 0 && selector.subscriptionNames !== undefined) {
      clauses.push('1 = 0');
    } else if (names.length > 0) {
      clauses.push(
        `target_type IN (${selector.targetTypes.map(() => '?').join(', ')}) AND target_name IN (${names.map(() => '?').join(', ')})`,
      );
      params.push(...selector.targetTypes, ...names);
    } else {
      clauses.push(`target_type IN (${selector.targetTypes.map(() => '?').join(', ')})`);
      params.push(...selector.targetTypes);
      if (selector.targetId !== undefined) {
        clauses.push('target_id = ?');
        params.push(selector.targetId);
      }
    }
  }
  return { range, fromMs, toMs, where: clauses.join(' AND '), params };
}

function isPatAction(action: string): boolean {
  return PAT_ACTIONS.includes(action);
}

function cleanLabel(value: unknown, max: number): string {
  const points = Array.from(
    stripControlChars(String(value ?? ''))
      .replace(/\s+/g, ' ')
      .trim(),
  );
  return points.length > max ? points.slice(0, max).join('') : points.join('');
}

function mapRow(row: TimelineRow): Record<string, unknown> {
  const action = cleanLabel(row.action, 80);
  const at = cleanLabel(row.created_at, 40);
  if (isPatAction(action)) {
    return {
      at,
      action,
      targetType: '',
      targetId: 0,
      targetName: '',
      username: '',
      origin: 'manual',
      proposal: '',
    };
  }
  const via = String(row.via ?? '');
  const proposalRaw = String(row.proposal ?? '');
  const aiProposal = via === 'ai_proposal' && PROPOSAL_PATTERN.test(proposalRaw);
  return {
    at,
    action,
    targetType: cleanLabel(row.target_type, 40),
    targetId: Number(row.target_id) || 0,
    targetName: cleanLabel(row.target_name, 80),
    username: cleanLabel(row.username, 80),
    origin: aiProposal ? 'ai_proposal' : 'manual',
    proposal: aiProposal ? proposalRaw : '',
  };
}

export const TIMELINE_SELECT_COLUMNS = `created_at, action, target_type, target_id, target_name, username,
  CASE WHEN json_valid(detail) THEN COALESCE(json_extract(detail, '$.via'), '') ELSE '' END AS via,
  CASE WHEN json_valid(detail) THEN COALESCE(json_extract(detail, '$.proposal'), '') ELSE '' END AS proposal`;

/** 时间线事件查询真实 SQL（测试以 EXPLAIN QUERY PLAN 引用，避免手写副本漂移）。 */
export function buildTimelineEventsSql(where: string): string {
  return `SELECT ${TIMELINE_SELECT_COLUMNS} FROM audit_logs WHERE ${where}
        ORDER BY created_at DESC, id DESC LIMIT ?`;
}

function queryEvents(
  db: PlatformDatabase,
  scope: TimelineScope,
): { events: Array<Record<string, unknown>>; total: number } {
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE ${scope.where}`)
    .get(...scope.params) as { n?: unknown };
  const total = Number(totalRow?.n) || 0;
  const rows = db
    .prepare(buildTimelineEventsSql(scope.where))
    .all(...scope.params, TIMELINE_EVENT_LIMIT + 1) as unknown as TimelineRow[];
  const events = rows.slice(0, TIMELINE_EVENT_LIMIT).map(mapRow);
  return { events, total };
}

/** 时间线只读查询（HTTP 与工具执行器共用）。 */
export function getConfigChanges(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
): Record<string, unknown> {
  const scope = buildScope(db, args, now);
  const { events, total } = queryEvents(db, scope);
  return {
    range: scope.range,
    window: { from: scope.fromMs, to: scope.toMs },
    events,
    total,
    cut: total > TIMELINE_EVENT_LIMIT,
    empty: events.length === 0,
    retentionNote: RETENTION_NOTE,
  };
}
