/*
 * 报表数据面（二）：订阅状态 / 体检 / 主机报表。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { hostStatus, HOST_ONLINE_WINDOW_MS } from '../../b4/hosts/series.js';
import { readCheckSettings } from '../../b3c/settings.js';
import { expireInfo, flowPercent } from '../../b3c/subscription/helpers.js';
import type { ReportWindow } from './windows.js';
import { iso, num, type CoverageInfo, type SqlNum } from './report-data-shared.js';

// ---------------------------------------------------------------------------
// subscription_status
// ---------------------------------------------------------------------------

export interface SubscriptionReportData {
  overview: {
    total: number;
    enabled: number;
    ok: number;
    failed: number;
    unknown: number;
    attention: number;
    flowWarn: number;
    expireWarn: number;
  };
  failedList: Array<{ name: string; errorKind: string; checkedAt: string }>;
  expireList: Array<{ name: string; reason: string; checkedAt: string }>;
  checkCountInWindow: number;
}

interface CheckLite {
  subscription_name: string;
  display_name: string;
  status: string;
  error_kind: string;
  upload: number | null;
  download: number | null;
  total: number | null;
  expire: number | null;
  no_flow: number;
  checked_at: string;
}

function latestChecks(db: PlatformDatabase): Map<string, CheckLite> {
  const rows = db
    .prepare(
      `SELECT c.subscription_name, c.display_name, c.status, c.error_kind, c.upload, c.download,
              c.total, c.expire, c.no_flow, c.checked_at
         FROM subscription_checks c
         JOIN (SELECT subscription_name, MAX(id) AS id FROM subscription_checks GROUP BY subscription_name) m
           ON m.id = c.id`,
    )
    .all() as unknown as CheckLite[];
  return new Map(rows.map((row) => [row.subscription_name, row]));
}

function checkAttentionOf(
  check: CheckLite,
  settings: { flowThreshold: number; expireDays: number },
  now: number,
): { flow: boolean; expire: boolean; reason: string } {
  if (check.status !== 'ok' || Number(check.no_flow) === 1) {
    return { flow: false, expire: false, reason: '' };
  }
  const percent = flowPercent({
    upload: check.upload,
    download: check.download,
    total: check.total,
  });
  const expire = expireInfo({ expire: check.expire }, now);
  const flow = percent !== null && percent >= settings.flowThreshold;
  const expireHit =
    expire.known &&
    !expire.noExpiry &&
    (expire.expired || (expire.daysLeft !== null && expire.daysLeft <= settings.expireDays));
  const reason = expireHit ? (expire.expired ? '已到期' : `剩余 ${expire.daysLeft} 天到期`) : '';
  return { flow, expire: expireHit, reason };
}

function summarizeSubscriptions(
  names: string[],
  states: Map<string, boolean>,
  latest: Map<string, CheckLite>,
  settings: { flowThreshold: number; expireDays: number },
  now: number,
): {
  overview: SubscriptionReportData['overview'];
  failedList: SubscriptionReportData['failedList'];
  expireList: SubscriptionReportData['expireList'];
} {
  const overview = {
    total: 0,
    enabled: 0,
    ok: 0,
    failed: 0,
    unknown: 0,
    attention: 0,
    flowWarn: 0,
    expireWarn: 0,
  };
  const failedList: SubscriptionReportData['failedList'] = [];
  const expireList: SubscriptionReportData['expireList'] = [];
  for (const name of names) {
    overview.total += 1;
    if (states.get(name) !== false) overview.enabled += 1;
    const check = latest.get(name);
    const status = check?.status || 'unknown';
    if (status === 'ok') overview.ok += 1;
    else if (status === 'failed') {
      overview.failed += 1;
      failedList.push({
        name: check?.display_name || name,
        errorKind: check?.error_kind || '',
        checkedAt: check?.checked_at || '',
      });
    } else overview.unknown += 1;
    if (!check) continue;
    const attention = checkAttentionOf(check, settings, now);
    if (attention.flow) overview.flowWarn += 1;
    if (attention.expire) {
      overview.expireWarn += 1;
      expireList.push({
        name: check.display_name || name,
        reason: attention.reason,
        checkedAt: check.checked_at,
      });
    }
    if (attention.flow || attention.expire) overview.attention += 1;
  }
  return {
    overview,
    failedList: failedList.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 20),
    expireList: expireList.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 20),
  };
}

function subscriptionReport(
  db: PlatformDatabase,
  window: ReportWindow,
  coverage: CoverageInfo,
  now: number,
): SubscriptionReportData {
  const states = new Map(
    (
      db.prepare('SELECT name, enabled FROM subscription_states').all() as Array<{
        name: string;
        enabled: number;
      }>
    ).map((row) => [row.name, Number(row.enabled) === 1]),
  );
  const latest = latestChecks(db);
  const names = [...new Set<string>([...states.keys(), ...latest.keys()])].sort();
  const settings = readCheckSettings(db);
  const { overview, failedList, expireList } = summarizeSubscriptions(
    names,
    states,
    latest,
    settings,
    now,
  );
  const countRow = db
    .prepare(
      'SELECT COUNT(*) AS n FROM subscription_checks WHERE checked_at >= ? AND checked_at < ?',
    )
    .get(iso(coverage.effectiveStartMs), iso(window.endMs)) as { n: unknown };
  return {
    overview,
    failedList,
    expireList,
    checkCountInWindow: coverage.noData ? 0 : num(countRow.n),
  };
}

// ---------------------------------------------------------------------------
// health
// ---------------------------------------------------------------------------

export interface HealthReportData {
  latest: {
    subscription: {
      at: string;
      total: number;
      passed: number;
      suspect: number;
      unknown: number;
    } | null;
    bookSource: {
      at: string;
      total: number;
      passed: number;
      suspect: number;
      unknown: number;
    } | null;
    tvbox: { at: string; total: number; passed: number; suspect: number; unknown: number } | null;
  };
  rounds: { subscriptionChecks: number; bookSourceRuns: number; tvboxRuns: number };
  suspects: Array<{ type: string; name: string; checkedAt: string }>;
}

function latestRunRow(
  db: PlatformDatabase,
  table: 'book_source_check_runs' | 'tvbox_check_runs',
): HealthReportData['latest']['bookSource'] {
  const row = db
    .prepare(
      `SELECT started_at, total, passed, suspect, unknown FROM ${table}
        ORDER BY started_at DESC, run_id DESC LIMIT 1`,
    )
    .get() as SqlNum | undefined;
  if (!row) return null;
  return {
    at: String(row.started_at ?? ''),
    total: num(row.total),
    passed: num(row.passed),
    suspect: num(row.suspect),
    unknown: num(row.unknown),
  };
}

function latestSubscriptionRound(db: PlatformDatabase): HealthReportData['latest']['subscription'] {
  const latest = latestChecks(db);
  if (latest.size === 0) return null;
  let at = '';
  let passed = 0;
  let suspect = 0;
  let unknown = 0;
  for (const check of latest.values()) {
    if (check.checked_at > at) at = check.checked_at;
    if (check.status === 'ok') passed += 1;
    else if (check.status === 'failed') suspect += 1;
    else unknown += 1;
  }
  return { at, total: latest.size, passed, suspect, unknown };
}

function healthSuspects(db: PlatformDatabase): HealthReportData['suspects'] {
  const out: HealthReportData['suspects'] = [];
  const bookRows = db
    .prepare(
      `SELECT source_name, checked_at FROM book_source_checks
        WHERE status = 'suspect'
          AND id IN (SELECT MAX(id) FROM book_source_checks GROUP BY source_hash)
        ORDER BY checked_at DESC LIMIT 20`,
    )
    .all() as unknown as SqlNum[];
  for (const row of bookRows) {
    out.push({
      type: 'book-source',
      name: String(row.source_name ?? ''),
      checkedAt: String(row.checked_at ?? ''),
    });
  }
  const tvboxRows = db
    .prepare(
      `SELECT COALESCE(NULLIF(target_name, ''), resource_name) AS name, checked_at FROM tvbox_checks
        WHERE status = 'suspect'
          AND id IN (SELECT MAX(id) FROM tvbox_checks GROUP BY resource_id, target_hash)
        ORDER BY checked_at DESC LIMIT 20`,
    )
    .all() as unknown as SqlNum[];
  for (const row of tvboxRows) {
    out.push({
      type: 'tvbox',
      name: String(row.name ?? ''),
      checkedAt: String(row.checked_at ?? ''),
    });
  }
  return out.slice(0, 20);
}

function healthReport(
  db: PlatformDatabase,
  window: ReportWindow,
  coverage: CoverageInfo,
): HealthReportData {
  const fromIso = iso(coverage.effectiveStartMs);
  const toIso = iso(window.endMs);
  const count = (sql: string): number => {
    if (coverage.noData) return 0;
    const row = db.prepare(sql).get(fromIso, toIso) as { n: unknown };
    return num(row.n);
  };
  return {
    latest: {
      subscription: latestSubscriptionRound(db),
      bookSource: latestRunRow(db, 'book_source_check_runs'),
      tvbox: latestRunRow(db, 'tvbox_check_runs'),
    },
    rounds: {
      subscriptionChecks: count(
        'SELECT COUNT(*) AS n FROM subscription_checks WHERE checked_at >= ? AND checked_at < ?',
      ),
      bookSourceRuns: count(
        'SELECT COUNT(*) AS n FROM book_source_check_runs WHERE started_at >= ? AND started_at < ?',
      ),
      tvboxRuns: count(
        'SELECT COUNT(*) AS n FROM tvbox_check_runs WHERE started_at >= ? AND started_at < ?',
      ),
    },
    suspects: coverage.noData ? [] : healthSuspects(db),
  };
}

// ---------------------------------------------------------------------------
// host
// ---------------------------------------------------------------------------

export interface HostReportData {
  hosts: Array<{
    name: string;
    group: string;
    status: string;
    cpuPct: number | null;
    memoryPct: number | null;
    agentVersion: string;
    alertEnabled: boolean;
  }>;
  counts: { total: number; online: number; offline: number; pending: number };
  offlineEvents: number;
  historyMeanAvailable: boolean;
}

function hostOfflineEvents(
  db: PlatformDatabase,
  window: ReportWindow,
  coverage: CoverageInfo,
): number {
  if (coverage.noData) return 0;
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM (
         SELECT received_ms - LAG(received_ms) OVER (PARTITION BY host_id ORDER BY received_ms) AS gap
           FROM host_samples WHERE received_ms >= ? AND received_ms < ?
       ) WHERE gap > ?`,
    )
    .get(coverage.effectiveStartMs, window.endMs, HOST_ONLINE_WINDOW_MS) as { n: unknown };
  return num(row.n);
}

function hostReport(
  db: PlatformDatabase,
  window: ReportWindow,
  coverage: CoverageInfo,
  now: number,
): HostReportData {
  const rows = db
    .prepare(
      `SELECT id, name, group_name, last_seen_ms, last_sample_json, last_agent_version, alert_enabled
         FROM hosts ORDER BY id ASC`,
    )
    .all() as unknown as SqlNum[];
  const counts = { total: rows.length, online: 0, offline: 0, pending: 0 };
  const hosts: HostReportData['hosts'] = [];
  for (const row of rows) {
    const status = hostStatus(num(row.last_seen_ms), now);
    if (status === 'online') counts.online += 1;
    else if (status === 'offline') counts.offline += 1;
    else counts.pending += 1;
    let cpuPct: number | null = null;
    let memoryPct: number | null = null;
    try {
      const sample = JSON.parse(String(row.last_sample_json || '{}')) as Record<string, unknown>;
      if (typeof sample.cpuPct === 'number' && Number.isFinite(sample.cpuPct))
        cpuPct = sample.cpuPct;
      const total = Number(sample.memTotalBytes);
      const used = Number(sample.memUsedBytes);
      if (total > 0 && Number.isFinite(used)) memoryPct = (used / total) * 100;
    } catch {
      /* 无采样 */
    }
    hosts.push({
      name: String(row.name ?? ''),
      group: String(row.group_name ?? ''),
      status,
      cpuPct,
      memoryPct,
      agentVersion: String(row.last_agent_version ?? '') || '未上报',
      alertEnabled: num(row.alert_enabled) === 1,
    });
  }
  return {
    hosts: hosts.slice(0, 20),
    counts,
    offlineEvents: hostOfflineEvents(db, window, coverage),
    historyMeanAvailable: false,
  };
}

export { subscriptionReport, healthReport, hostReport };
