/*
 * B6a 服务证书到期提醒（4.5.0）：HTTPS 监控项证书剩余 ≤30/≤7/≤1 天各提醒一次。
 *
 * - 只读取探测已落库的 `service_monitors.cert_expires_at`（probeHttp 的 valid_to），
 *   不新增任何 TLS/DNS 查询，也不解密目标地址；
 * - 只处理启用、开启通知且最近读取到证书的监控（HTTP/TCP/Ping 没有证书值）；
 * - 首次观察已落入更紧档时只发当前档，不补发已错过的宽档；
 * - 去重键 = 监控 id + 证书到期时间 + 档位；续期（到期时间变化）后重新计档；
 * - 投递全部失败按 30 分钟退避重试，不随扫描 tick 重发（SEC-11）；
 * - 正文只含名称、分组、类型、剩余天数、证书到期日、档位与本地时间。
 */
import { errText } from '../../infra/logger.js';
import { activeWindowFor } from '../monitor-services/maintenance.js';
import { loadActiveMaintenanceWindows } from './maintenance-notify.js';
import { scheduleInitial, setTimer } from './tasks-support.js';
import { formatLocalTime } from './monitor-notify.js';
import type { DispatchFn } from './host-alert-dispatch.js';
import type { LogSink, NotifyPayload } from './monitor-notify.js';
import type { PlatformDatabase, SqlRow } from '../../types/db.js';

export const CERT_TIERS = Object.freeze([30, 7, 1]);
export const CERT_NOTICE_RETRY_MS = 30 * 60 * 1000;
export const CERT_MAX_DISPATCH_PER_TICK = 20;

const DAY_MS = 24 * 60 * 60 * 1000;
// eslint-disable-next-line no-control-regex -- 有意剥离 C0/DEL 控制字符
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g;

interface CertStateRow extends SqlRow {
  last_attempt_at: string | null;
  sent_at: string | null;
}

/** 证书扫描行（SELECT id,name,group_name,enabled,cert_expires_at；WHERE 保证 cert 非空）。 */
interface CertMonitorRow extends SqlRow {
  id: number;
  name: string;
  group_name: string;
  enabled: number;
  cert_expires_at: string;
}

interface CertNoticeContext {
  db: PlatformDatabase;
  dispatch: DispatchFn;
  nowMs: number;
  log?: LogSink | null;
  dispatches: number;
}

interface CertNoticeSchedulerContext {
  db: PlatformDatabase;
  dispatch: DispatchFn | null;
  clock: () => unknown;
  log?: LogSink | null;
  stopped: Set<string>;
  timers: Map<string, NodeJS.Timeout>;
  signal?: AbortSignal;
}

function cleanText(value: unknown, max: number): string {
  const text = String(value ?? '')
    .replace(CONTROL_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, max);
}

/** catch 变量（unknown）的异常对象边界视图：只读取既有 name/message。 */
function errorLike(err: unknown) {
  return err as { name?: unknown; message?: unknown } | null | undefined;
}

function parseTime(value: unknown): number {
  const time = Date.parse(String(value || ''));
  return Number.isFinite(time) ? time : 0;
}

function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

/** 剩余天数 → 当前档位（1/7/30），>30 天或已过期返回 null（过期不发证书提醒）。 */
export function certTierOf(remainingDays: number): number | null {
  if (!Number.isFinite(remainingDays) || remainingDays < 1) return null;
  if (remainingDays <= 1) return 1;
  if (remainingDays <= 7) return 7;
  if (remainingDays <= 30) return 30;
  return null;
}

function readState(
  db: PlatformDatabase,
  monitorId: unknown,
  expiresAt: unknown,
  tier: unknown,
): CertStateRow | null {
  try {
    return (
      (db
        .prepare(
          `SELECT * FROM service_cert_notice_state
            WHERE monitor_id = ? AND cert_expires_at = ? AND tier = ?`,
        )
        .get(Number(monitorId), String(expiresAt), Number(tier)) as CertStateRow | undefined) ||
      null
    );
  } catch {
    return null;
  }
}

function writeState(
  db: PlatformDatabase,
  monitorId: unknown,
  expiresAt: unknown,
  tier: unknown,
  fields: { attemptAt?: string; sentAt?: string },
): void {
  const current = readState(db, monitorId, expiresAt, tier);
  const attemptAt =
    fields.attemptAt === undefined ? current?.last_attempt_at || '' : fields.attemptAt;
  const sentAt = fields.sentAt === undefined ? current?.sent_at || '' : fields.sentAt;
  db.prepare(
    `INSERT INTO service_cert_notice_state
       (monitor_id, cert_expires_at, tier, last_attempt_at, sent_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(monitor_id, cert_expires_at, tier) DO UPDATE SET
       last_attempt_at = excluded.last_attempt_at,
       sent_at = excluded.sent_at`,
  ).run(Number(monitorId), String(expiresAt), Number(tier), attemptAt, sentAt);
}

function buildPayload(
  row: CertMonitorRow,
  {
    expiresAt,
    days,
    tier,
    nowMs,
  }: { expiresAt: string; days: number; tier: number; nowMs: number },
): NotifyPayload {
  const name = cleanText(row.name, 60) || `服务 ${row.id}`;
  const group = cleanText(row.group_name, 20) || '未分组';
  const expiryDate = new Date(expiresAt).toISOString().slice(0, 10);
  return {
    eventType: 'service_cert_expiring',
    eventKey: `cert:${Number(row.id)}:${expiresAt}:${tier}`,
    objectName: name,
    title: `服务证书即将到期：${name}（剩余 ${days} 天）`,
    message: [
      `服务：${name}`,
      `分组：${group}`,
      '类型：HTTPS',
      `剩余天数：${days} 天`,
      `证书到期日：${expiryDate}`,
      `提醒档位：${tier} 天`,
      `时间：${formatLocalTime(nowMs)}`,
    ].join('\n'),
    minIntervalMinutes: 0,
  };
}

function notifyOne(
  ctx: CertNoticeContext,
  row: CertMonitorRow,
  info: { expiresAt: string; days: number; tier: number; nowMs: number },
): void {
  if (ctx.dispatches >= CERT_MAX_DISPATCH_PER_TICK) return;
  const state = readState(ctx.db, row.id, info.expiresAt, info.tier);
  if (String(state?.sent_at || '')) return;
  const lastAttempt = parseTime(state?.last_attempt_at);
  if (lastAttempt && ctx.nowMs - lastAttempt < CERT_NOTICE_RETRY_MS) return;
  const payload = buildPayload(row, info);
  payload.onSettled = (outcome) => {
    try {
      if (outcome?.delivered) {
        writeState(ctx.db, row.id, info.expiresAt, info.tier, {
          attemptAt: isoOf(ctx.nowMs),
          sentAt: isoOf(ctx.nowMs),
        });
      }
    } catch (err) {
      ctx.log?.warn?.('证书提醒状态写入失败', { id: Number(row.id), name: errorLike(err)?.name });
    }
  };
  const result = ctx.dispatch(payload);
  if (Number(result?.queued) > 0) {
    ctx.dispatches += 1;
    writeState(ctx.db, row.id, info.expiresAt, info.tier, { attemptAt: isoOf(ctx.nowMs) });
  }
}

/**
 * 执行一轮证书到期判定；可注入 nowMs / dispatch。返回 { checked, dispatched }。
 */
export function runCertNoticeCycle({
  db,
  dispatch,
  nowMs = Date.now(),
  log = null,
}: {
  db?: PlatformDatabase;
  dispatch?: DispatchFn | null;
  nowMs?: number;
  log?: LogSink | null;
} = {}): { checked: number; dispatched: number } {
  if (!db || typeof dispatch !== 'function') return { checked: 0, dispatched: 0 };
  const rows = db
    .prepare(
      `SELECT id, name, group_name, enabled, cert_expires_at
         FROM service_monitors
        WHERE enabled = 1 AND notify_enabled = 1 AND type = 'http'
          AND cert_expires_at IS NOT NULL AND cert_expires_at <> ''`,
    )
    .all() as CertMonitorRow[];
  const ctx = { db, dispatch, nowMs, log, dispatches: 0 };
  // 维护窗口内跳过证书提醒：不构建、不派发、不写 sent_at/last_attempt_at。
  const windows = loadActiveMaintenanceWindows(db, nowMs);
  let checked = 0;
  for (const row of rows) {
    checked += 1;
    try {
      if (activeWindowFor(row, windows, nowMs)) continue;
      const expiresAt = parseTime(row.cert_expires_at);
      if (!expiresAt) continue;
      // 续期后清理旧到期时间的档位状态，避免旧键无限增长。
      db.prepare(
        'DELETE FROM service_cert_notice_state WHERE monitor_id = ? AND cert_expires_at <> ?',
      ).run(Number(row.id), String(row.cert_expires_at));
      const remainingMs = expiresAt - nowMs;
      if (remainingMs <= 0) continue;
      const days = Math.ceil(remainingMs / DAY_MS);
      const tier = certTierOf(days);
      if (!tier) continue;
      notifyOne(ctx, row, { expiresAt: String(row.cert_expires_at), days, tier, nowMs });
    } catch (err) {
      log?.warn?.('证书到期判定失败', { id: Number(row.id), error: errText(errorLike(err)) });
    }
  }
  return { checked, dispatched: ctx.dispatches };
}

/** 定时器包装：10 分钟一轮（证书按天变化，不需要高频），带 running 守卫。 */
export function startCertNoticeScheduler(ctx: CertNoticeSchedulerContext): void {
  if (ctx.stopped.has('cert-notices')) return;
  let running = false;
  const tick = () => {
    if (running || ctx.signal?.aborted || ctx.stopped.has('cert-notices')) return;
    running = true;
    try {
      runCertNoticeCycle({
        db: ctx.db,
        dispatch: ctx.dispatch,
        nowMs: Number(ctx.clock()),
        log: ctx.log,
      });
    } catch (err) {
      ctx.log?.warn?.('证书到期提醒任务失败', { error: errText(errorLike(err)) });
    } finally {
      running = false;
    }
  };
  scheduleInitial(ctx, 'cert-notices', tick, 60_000);
  setTimer(ctx, 'cert-notices', setInterval(tick, 10 * 60_000));
}
