/*
 * B6a 聚合/MCP 聚合到期提醒（4.5.0）：
 * - 到期前提醒：启用且带有效到期时间的记录，剩余天数 ≤ 设置值（默认 7，1–60）
 *   时发一次「聚合即将到期」；每个记录每个到期时间一次；
 * - 到期提醒：到期扫描把记录自动停用（UPDATE ... WHERE enabled = 1 且 changes=1）
 *   之后发一次「聚合到期」；手动停用的记录不发；
 * - 续期（到期时间变化）后重新计档；旧到期时间的去重行在扫描时清理；
 * - 到期前提醒投递全部失败按 30 分钟退避重试，不随 15 秒扫描重发（SEC-11）；
 * - 到期通知（aggregate_expired）停用成功后登记待发，每 tick 最多 20 条，
 *   剩余下一轮补发；每条只尝试一次，失败不重试（F-01/F-04）；
 * - 正文只含名称、对象类型、到期时间、剩余天数、续期/停用说明与本地时间，
 *   不含公开 slug、token、URL 或目标地址。
 */
import { errText } from '../../infra/logger.js';
import { formatLocalTime } from './monitor-notify.js';
import type { DispatchFn } from './host-alert-dispatch.js';
import type { LogSink, NotifyPayload } from './monitor-notify.js';
import type { PlatformDatabase, SqlRow, SqlValue } from '../../types/db.js';

export const EXPIRY_NOTICE_RETRY_MS = 30 * 60 * 1000;
export const EXPIRY_MAX_DISPATCH_PER_TICK = 20;
export const EXPIRY_REMINDER_DAYS_MIN = 1;
export const EXPIRY_REMINDER_DAYS_MAX = 60;
export const EXPIRY_REMINDER_DAYS_DEFAULT = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
// SQL 排除的安全余量：SQLite 毫秒舍入与 julianday 浮点误差 < 2ms，1s 裕量下只会多选不会漏选。
const SQL_EXCLUSION_MARGIN_MS = 1_000;
// eslint-disable-next-line no-control-regex -- 有意剥离 C0/DEL 控制字符
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g;

/** 严格 ISO-UTC（Z 结尾、含秒、可选 3 位毫秒）形态；无时区/空格分隔/偏移/RFC2822 等一律进候选。 */
const ISO_UTC_SHAPE_SQL = `(
      expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z'
      OR expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
    )`;

/**
 * 候选谓词：只排除「严格 ISO-UTC 且 SQLite 可解析且解析时刻晚于 cutoff」的行，其余进候选交 JS 终审。
 * cutoff 为 ? 绑定；julianday() 须先减 Unix 纪元儒略日 2440587.5（冻结字面量）再乘 86400000 换 Unix 毫秒。
 */
function sqlFutureExclusion(cutoffMs: number): { clause: string; args: [number] } {
  return {
    clause: `AND NOT (${ISO_UTC_SHAPE_SQL}
      AND julianday(expires_at) IS NOT NULL
      AND (julianday(expires_at) - 2440587.5) * 86400000.0 > ?)`,
    args: [cutoffMs],
  };
}

interface ExpirySource {
  label: string;
  keyPrefix: string;
  objectTable: string;
  stateTable: string;
  idColumn: string;
  kindColumn?: string;
}

const SOURCES: Readonly<Record<string, ExpirySource>> = Object.freeze({
  aggregates: {
    label: '聚合',
    keyPrefix: 'aggregate',
    objectTable: 'aggregates',
    stateTable: 'aggregate_expiry_notice_state',
    idColumn: 'aggregate_id',
    kindColumn: 'kind',
  },
  mcp_aggregations: {
    label: 'MCP 聚合',
    keyPrefix: 'mcp-aggregate',
    objectTable: 'mcp_aggregations',
    stateTable: 'mcp_aggregate_expiry_notice_state',
    idColumn: 'aggregation_id',
  },
});

interface ExpiryStateRow extends SqlRow {
  last_attempt_at: string;
  sent_at: string;
}

/** 到期扫描 SELECT 列（id/name/expires_at 必然存在）。 */
interface ExpiryObjectRow extends SqlRow {
  id: number;
  name: string;
  expires_at: string;
  kind: string;
}

interface ExpiryContext {
  db: PlatformDatabase;
  dispatch: DispatchFn;
  nowMs: number;
  log?: LogSink | null;
  dispatches: number;
}

function sourceOf(table: string): ExpirySource | null {
  return SOURCES[table] || null;
}

function cleanText(value: unknown, max: number): string {
  const text = String(value ?? '')
    .replace(CONTROL_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, max);
}

function errLike(err: unknown) {
  return err as { name?: unknown; message?: unknown } | null | undefined;
}

function parseTime(value: unknown): number {
  const time = Date.parse(String(value || ''));
  return Number.isFinite(time) ? time : 0;
}

function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

/** 把设置值收敛为 1–60 的整数；缺失/非法回落默认 7 天。 */
export function normalizeReminderDays(value: unknown): number {
  const days = Number(value);
  return Number.isSafeInteger(days) &&
    days >= EXPIRY_REMINDER_DAYS_MIN &&
    days <= EXPIRY_REMINDER_DAYS_MAX
    ? days
    : EXPIRY_REMINDER_DAYS_DEFAULT;
}

function stateKeyOf(source: ExpirySource, id: unknown, expiresAt: unknown, kind: string): string {
  return `${source.keyPrefix}:${Number(id)}:${String(expiresAt)}:${kind}`;
}

function readState(
  db: PlatformDatabase,
  source: ExpirySource,
  id: unknown,
  expiresAt: unknown,
  kind: unknown,
): ExpiryStateRow | null {
  try {
    return (
      (db
        .prepare(
          `SELECT * FROM ${source.stateTable}
            WHERE ${source.idColumn} = ? AND expires_at = ? AND kind = ?`,
        )
        .get(Number(id), String(expiresAt), String(kind)) as ExpiryStateRow | undefined) || null
    );
  } catch {
    return null;
  }
}

function writeState(
  db: PlatformDatabase,
  source: ExpirySource,
  id: unknown,
  expiresAt: unknown,
  kind: string,
  fields: { attemptAt?: string; sentAt?: string },
): void {
  const current = readState(db, source, id, expiresAt, kind);
  const attemptAt =
    fields.attemptAt === undefined ? current?.last_attempt_at || '' : fields.attemptAt;
  const sentAt = fields.sentAt === undefined ? current?.sent_at || '' : fields.sentAt;
  db.prepare(
    `INSERT INTO ${source.stateTable}
       (${source.idColumn}, expires_at, kind, last_attempt_at, sent_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(${source.idColumn}, expires_at, kind) DO UPDATE SET
       last_attempt_at = excluded.last_attempt_at,
       sent_at = excluded.sent_at`,
  ).run(Number(id), String(expiresAt), String(kind), attemptAt, sentAt);
}

/**
 * 集合级清理续期后的旧到期时间去重键（SEC-13；远离临期的续期行也清理，AC-05 k 行）。
 * 覆盖面为「启用 + expires_at 非空」全集：与旧的逐行 prune 相比，不可解析文本行现在也清理旧键（明示不等价项）。
 */
function pruneExpiryStateSetLevel(db: PlatformDatabase, source: ExpirySource): void {
  try {
    db.prepare(
      `DELETE FROM ${source.stateTable} AS state
        WHERE EXISTS (SELECT 1 FROM ${source.objectTable} AS obj
          WHERE obj.id = state.${source.idColumn} AND obj.enabled = 1
            AND obj.expires_at IS NOT NULL AND obj.expires_at <> '')
        AND state.expires_at <> (SELECT obj.expires_at FROM ${source.objectTable} AS obj
          WHERE obj.id = state.${source.idColumn})`,
    ).run();
  } catch {
    /* 清理失败只会多保留旧键 */
  }
}

/** 到期时间变化（续期）后清理旧键；按对象清理，保持状态有界（SEC-13）。 */
export function pruneExpiryState(
  db: PlatformDatabase,
  table: string,
  id: unknown,
  expiresAt: unknown,
): void {
  const source = sourceOf(table);
  if (!source) return;
  try {
    db.prepare(
      `DELETE FROM ${source.stateTable} WHERE ${source.idColumn} = ? AND expires_at <> ?`,
    ).run(Number(id), String(expiresAt));
  } catch {
    /* 清理失败只会多保留旧键 */
  }
}

function isSubstoreRow(source: ExpirySource, row: ExpiryObjectRow): boolean {
  return source.objectTable === 'aggregates' && row.kind === 'substore';
}

function buildExpiringPayload({
  source,
  row,
  expiresAt,
  days,
  nowMs,
}: {
  source: ExpirySource;
  row: ExpiryObjectRow;
  expiresAt: number;
  days: number;
  nowMs: number;
}): NotifyPayload {
  const name = cleanText(row.name, 60) || `${source.label} ${row.id}`;
  const hint = isSubstoreRow(source, row)
    ? '提示：请在到期前续期，到期后订阅链接会返回到期占位节点。'
    : '提示：请在到期前续期，到期后公开链接会失效。';
  return {
    eventType: 'aggregate_expiring',
    eventKey: stateKeyOf(source, row.id, row.expires_at, 'expiring'),
    objectName: name,
    title: `聚合即将到期：${name}`,
    message: [
      `名称：${name}`,
      `对象类型：${source.label}`,
      `到期时间：${formatLocalTime(expiresAt)}`,
      `剩余天数：${days} 天`,
      hint,
      `时间：${formatLocalTime(nowMs)}`,
    ].join('\n'),
    minIntervalMinutes: 0,
  };
}

function buildExpiredPayload({
  source,
  row,
  expiresAt,
  nowMs,
}: {
  source: ExpirySource;
  row: ExpiryObjectRow;
  expiresAt: number;
  nowMs: number;
}): NotifyPayload {
  const name = cleanText(row.name, 60) || `${source.label} ${row.id}`;
  const substore = isSubstoreRow(source, row);
  return {
    eventType: 'aggregate_expired',
    eventKey: stateKeyOf(source, row.id, row.expires_at, 'expired'),
    objectName: name,
    title: `聚合到期：${name}`,
    message: [
      `名称：${name}`,
      `对象类型：${source.label}`,
      `到期时间：${formatLocalTime(expiresAt)}`,
      substore
        ? '说明：订阅已到期，公开链接返回「当前订阅已到期停止」占位节点。'
        : '说明：到期后已自动停用，原公开链接已失效。',
      substore ? '提示：续期后自动恢复访问。' : '提示：续期后重新启用可恢复访问。',
      `时间：${formatLocalTime(nowMs)}`,
    ].join('\n'),
    minIntervalMinutes: 0,
  };
}

function maybeNotifyExpiring(
  ctx: ExpiryContext,
  source: ExpirySource,
  row: ExpiryObjectRow,
  expiresAt: number,
  days: number,
): void {
  if (ctx.dispatches >= EXPIRY_MAX_DISPATCH_PER_TICK) return;
  const state = readState(ctx.db, source, row.id, row.expires_at, 'expiring');
  if (String(state?.sent_at || '')) return;
  const lastAttempt = parseTime(state?.last_attempt_at);
  if (lastAttempt && ctx.nowMs - lastAttempt < EXPIRY_NOTICE_RETRY_MS) return;
  const payload = buildExpiringPayload({ source, row, expiresAt, days, nowMs: ctx.nowMs });
  payload.onSettled = (outcome) => {
    try {
      if (outcome?.delivered) {
        writeState(ctx.db, source, row.id, row.expires_at, 'expiring', {
          attemptAt: isoOf(ctx.nowMs),
          sentAt: isoOf(ctx.nowMs),
        });
      }
    } catch (err) {
      ctx.log?.warn?.('聚合临期提醒状态写入失败', { id: Number(row.id), name: errLike(err)?.name });
    }
  };
  const result = ctx.dispatch(payload);
  if (Number(result?.queued) > 0) {
    ctx.dispatches += 1;
    writeState(ctx.db, source, row.id, row.expires_at, 'expiring', {
      attemptAt: isoOf(ctx.nowMs),
    });
  }
}

/**
 * 到期前提醒扫描（普通聚合 + MCP 聚合）；可注入 nowMs / reminderDays / dispatch。
 * 候选在查询内筛选（宁可多选不可漏选），JS 终审；checked 为候选行数（允许不等价的内部统计）。
 */
export function runAggregateExpiringNotices({
  db,
  dispatch,
  nowMs = Date.now(),
  reminderDays = EXPIRY_REMINDER_DAYS_DEFAULT,
  log = null,
}: {
  db?: PlatformDatabase;
  dispatch?: DispatchFn | null;
  nowMs?: number;
  reminderDays?: unknown;
  log?: LogSink | null;
} = {}): { checked: number; dispatched: number } {
  if (!db || typeof dispatch !== 'function') return { checked: 0, dispatched: 0 };
  const days = normalizeReminderDays(reminderDays);
  const ctx = { db, dispatch, nowMs, log, dispatches: 0 };
  let checked = 0;
  for (const table of Object.keys(SOURCES)) {
    const source = SOURCES[table];
    // 集合级清理旧到期时间去重状态（候选收窄后无法再逐行覆盖，含远离临期的行）。
    pruneExpiryStateSetLevel(db, source);
    const kindSelect = source.kindColumn ? `, ${source.kindColumn} AS kind` : ", '' AS kind";
    const exclusion = sqlFutureExclusion(nowMs + days * DAY_MS + SQL_EXCLUSION_MARGIN_MS);
    const rows = db
      .prepare(
        `SELECT id, name, expires_at${kindSelect} FROM ${table}
          WHERE enabled = 1 AND expires_at IS NOT NULL AND expires_at <> '' ${exclusion.clause}`,
      )
      .all(...exclusion.args) as ExpiryObjectRow[];
    for (const row of rows) {
      checked += 1;
      try {
        const expiresAt = parseTime(row.expires_at);
        if (!expiresAt) continue;
        const remainingMs = expiresAt - nowMs;
        if (remainingMs <= 0) continue;
        const remainingDays = Math.ceil(remainingMs / DAY_MS);
        if (remainingDays > days) continue;
        maybeNotifyExpiring(ctx, source, row, expiresAt, remainingDays);
      } catch (err) {
        log?.warn?.('聚合临期判定失败', { id: Number(row.id), error: errText(errLike(err)) });
      }
    }
  }
  return { checked, dispatched: ctx.dispatches };
}

/**
 * 登记「到期通知待发」并返回是否首次登记（ON CONFLICT DO NOTHING，changes=1）。
 * 真正的派发由 runAggregateExpiredNotices 限量完成（F-01）；同一记录同一到期时间
 * 只登记一次，重新启用再停用也不重复通知。订阅聚合到期不停用，也以首次登记去重审计。
 */
export function markAggregateExpiredPending({
  db,
  table,
  row,
  log = null,
}: {
  db?: PlatformDatabase;
  table: string;
  row?: { id: unknown; expires_at?: SqlValue } | null;
  log?: LogSink | null;
}): boolean {
  const source = sourceOf(table);
  if (!source || !db || !row?.expires_at) return false;
  const expiresAt = parseTime(row.expires_at);
  if (!expiresAt) return false;
  try {
    const result = db
      .prepare(
        `INSERT INTO ${source.stateTable}
           (${source.idColumn}, expires_at, kind, last_attempt_at, sent_at)
         VALUES (?, ?, 'expired', '', '')
         ON CONFLICT(${source.idColumn}, expires_at, kind) DO NOTHING`,
      )
      .run(Number(row.id), String(row.expires_at));
    return Number(result.changes) === 1;
  } catch (err) {
    log?.warn?.('聚合到期通知登记失败', { id: Number(row.id), error: errText(errLike(err)) });
    return false;
  }
}

function pendingExpiredRows(
  db: PlatformDatabase,
  source: ExpirySource,
  limit: number,
): ExpiryObjectRow[] {
  const kindSelect = source.kindColumn ? `, obj.${source.kindColumn} AS kind` : ", '' AS kind";
  const enabledSql = source.kindColumn
    ? "(obj.enabled = 0 OR obj.kind = 'substore')"
    : 'obj.enabled = 0';
  return db
    .prepare(
      `SELECT obj.id, obj.name, obj.expires_at${kindSelect}
         FROM ${source.objectTable} AS obj
         JOIN ${source.stateTable} AS state
           ON state.${source.idColumn} = obj.id
          AND state.expires_at = obj.expires_at
          AND state.kind = 'expired'
        WHERE ${enabledSql}
          AND state.last_attempt_at = ''
          AND state.sent_at = ''
        ORDER BY obj.expires_at ASC, obj.id ASC
        LIMIT ?`,
    )
    .all(Number(limit)) as ExpiryObjectRow[];
}

/**
 * 派发待发的聚合到期通知：单 tick 最多 EXPIRY_MAX_DISPATCH_PER_TICK 条（与主机/证书一致），
 * 超出部分留到下一轮（F-01）。每条只尝试一次，失败不重试（F-04）；派发后即写状态，
 * 避免无渠道或渠道异常时每 tick 重扫。
 */
export function runAggregateExpiredNotices({
  db,
  dispatch,
  nowMs = Date.now(),
  log = null,
  maxPerTick = EXPIRY_MAX_DISPATCH_PER_TICK,
}: {
  db?: PlatformDatabase;
  dispatch?: DispatchFn | null;
  nowMs?: number;
  log?: LogSink | null;
  maxPerTick?: number;
} = {}): { dispatched: number } {
  if (!db || typeof dispatch !== 'function') return { dispatched: 0 };
  const limit =
    Number.isSafeInteger(maxPerTick) && maxPerTick > 0 ? maxPerTick : EXPIRY_MAX_DISPATCH_PER_TICK;
  let dispatched = 0;
  for (const source of Object.values(SOURCES)) {
    if (dispatched >= limit) break;
    let rows;
    try {
      rows = pendingExpiredRows(db, source, limit - dispatched);
    } catch (err) {
      log?.warn?.('聚合到期通知扫描失败', { error: errText(errLike(err)) });
      continue;
    }
    for (const row of rows) {
      if (dispatched >= limit) break;
      const expiresAt = parseTime(row.expires_at);
      if (!expiresAt || expiresAt > nowMs) continue;
      try {
        const payload = buildExpiredPayload({ source, row, expiresAt, nowMs });
        dispatch(payload);
      } catch (err) {
        log?.warn?.('聚合到期通知派发失败', { id: Number(row.id), error: errText(errLike(err)) });
      }
      try {
        writeState(db, source, row.id, row.expires_at, 'expired', {
          attemptAt: isoOf(nowMs),
          sentAt: isoOf(nowMs),
        });
      } catch (err) {
        log?.warn?.('聚合到期通知状态写入失败', {
          id: Number(row.id),
          error: errText(errLike(err)),
        });
      }
      dispatched += 1;
    }
  }
  return { dispatched };
}

/** 到期扫描上下文：只读 db，审计与 MCP 关流走 services，日志可选。 */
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
  b5b?: {
    gateway?: {
      closeForEndpoint?: (endpointType: string, endpointId: number, reason: string) => unknown;
      state?: {
        closeForEndpoint?: (endpointType: string, endpointId: number, reason: string) => unknown;
      };
    };
  };
}

function sweepServicesOf(ctx: ExpirySweepContext): SweepServices {
  return (ctx.services && typeof ctx.services === 'object' ? ctx.services : {}) as SweepServices;
}

function writeExpireAudit(ctx: ExpirySweepContext, table: string, row: ExpireRow): void {
  try {
    sweepServicesOf(ctx).auditWriter?.write?.({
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
    ctx.log?.warn?.('聚合到期通知登记异常', { id: Number(row.id), error: errText(errLike(err)) });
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
    .run(isoOf(now), Number(row.id));
  if (Number(changed.changes) !== 1) return;
  if (table === 'mcp_aggregations') {
    try {
      const gateway = sweepServicesOf(ctx).b5b?.gateway;
      const close = gateway?.closeForEndpoint || gateway?.state?.closeForEndpoint;
      close?.('aggregation', Number(row.id), 'endpoint_disabled');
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
  // 只排除 SQL 解析时刻晚于 now+1s 的严格 ISO-UTC 行；被排除行 JS 亦判 > now，行为一致。
  const exclusion = sqlFutureExclusion(now + SQL_EXCLUSION_MARGIN_MS);
  const rows = ctx.db
    .prepare(
      `SELECT ${columns} FROM ${table}
        WHERE enabled = 1 AND expires_at IS NOT NULL AND expires_at <> '' ${exclusion.clause}`,
    )
    .all(...exclusion.args) as ExpireRow[];
  for (const row of rows) expireRow(ctx, table, row, now);
}
