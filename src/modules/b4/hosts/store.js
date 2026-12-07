import { HttpError } from '../../../infra/errors.js';
import { maskHostToken } from '../../../shared/host-token.js';
import { hostNameKey } from '../../monitor-hosts/validation.js';
import {
  BUCKET_COUNT,
  BUCKET_MS,
  RATE_MAX_INTERVAL_MS,
  buildSeriesEntry,
  emptySeries,
  groupByHost,
  hostStatus,
  parseLastSample,
  parseLastUpgrade,
  parseTags,
} from './series.js';

/*
 * 3.0-B4 主机与采样存取层（注入 db）。
 *
 * - hosts 行是管理字段 + token 密文/哈希/提示 + 最后状态摘要；
 * - host_samples 只存核心指标（cpu_cores/virt/latency/packet_loss 只进 last_sample_json）；
 * - 删除主机显式级联采样与短链；采样 + 最后摘要同一事务写入。
 */

function upgradeUpdate(upgrade, receivedAt) {
  if (!upgrade) return { columns: '', values: [] };
  return {
    columns:
      ', last_upgrade_status = ?, last_upgrade_from = ?, last_upgrade_to = ?,' +
      ' last_upgrade_error = ?, last_upgrade_at = ?',
    values: [upgrade.status, upgrade.from, upgrade.to, upgrade.error, receivedAt],
  };
}

function mapConstraintError(error) {
  const message = String(error?.message || '');
  if (message.includes('UNIQUE constraint failed: hosts.name_key')) {
    return new HttpError(409, '主机名称已存在', { code: 'conflict' });
  }
  if (message.includes('UNIQUE constraint failed: hosts.token_hash')) {
    return new HttpError(500, '服务器内部错误', { code: 'internal_error' });
  }
  return error;
}

export function listHostRows(db) {
  return db.prepare('SELECT * FROM hosts ORDER BY id ASC').all();
}

export function findHostRowById(db, id) {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return db.prepare('SELECT * FROM hosts WHERE id = ?').get(id) || null;
}

export function countHosts(db) {
  return Number(db.prepare('SELECT COUNT(*) AS count FROM hosts').get().count);
}

export function insertHostRow(db, { name, group, expiresAt, tags, tokenParts }) {
  const now = new Date().toISOString();
  try {
    const result = db
      .prepare(
        `INSERT INTO hosts
           (name, name_key, group_name, token_cipher, token_hash, token_hint,
            expires_at, tags, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        name,
        hostNameKey(name),
        group,
        tokenParts.cipher,
        tokenParts.hash,
        tokenParts.hint,
        expiresAt,
        JSON.stringify(tags),
        now,
        now,
      );
    return findHostRowById(db, Number(result.lastInsertRowid));
  } catch (error) {
    throw mapConstraintError(error);
  }
}

const ALERT_COLUMNS = Object.freeze({
  alertEnabled: 'alert_enabled',
  alertCpuPct: 'alert_cpu_pct',
  alertMemoryPct: 'alert_memory_pct',
  alertDiskPct: 'alert_disk_pct',
  alertLoadPerCore: 'alert_load_per_core',
  alertDurationMinutes: 'alert_duration_minutes',
});

function alertAssignments(changes) {
  const assignments = [];
  const values = [];
  for (const [field, column] of Object.entries(ALERT_COLUMNS)) {
    if (!Object.hasOwn(changes, field)) continue;
    assignments.push(`${column} = ?`);
    values.push(field === 'alertEnabled' ? (changes[field] ? 1 : 0) : changes[field]);
  }
  return { assignments, values };
}

export function updateHostRow(db, id, changes) {
  const assignments = [];
  const values = [];
  if (Object.hasOwn(changes, 'name')) {
    assignments.push('name = ?', 'name_key = ?');
    values.push(changes.name, hostNameKey(changes.name));
  }
  if (Object.hasOwn(changes, 'group')) {
    assignments.push('group_name = ?');
    values.push(changes.group);
  }
  if (Object.hasOwn(changes, 'expiresAt')) {
    assignments.push('expires_at = ?');
    values.push(changes.expiresAt);
  }
  if (Object.hasOwn(changes, 'tags')) {
    assignments.push('tags = ?');
    values.push(JSON.stringify(changes.tags));
  }
  if (Object.hasOwn(changes, 'autoUpdate')) {
    assignments.push('auto_update = ?');
    values.push(changes.autoUpdate ? 1 : 0);
  }
  const alert = alertAssignments(changes);
  let resetAlert = false;
  if (Object.hasOwn(changes, 'alertEnabled')) {
    const current = db.prepare('SELECT alert_enabled FROM hosts WHERE id = ?').get(id);
    const wasEnabled = Number(current?.alert_enabled) === 1;
    if (wasEnabled !== changes.alertEnabled) {
      // 开启/关闭都重新计时：开启后只统计开启时刻之后的样本，关闭时清掉冷却状态。
      assignments.push('alert_enabled_at_ms = ?');
      values.push(changes.alertEnabled ? Date.now() : 0);
      resetAlert = true;
    }
  }
  assignments.push(...alert.assignments);
  values.push(...alert.values);
  assignments.push('updated_at = ?');
  values.push(new Date().toISOString(), id);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`UPDATE hosts SET ${assignments.join(', ')} WHERE id = ?`).run(...values);
    if (resetAlert) db.prepare('DELETE FROM host_alert_state WHERE host_id = ?').run(id);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已经回滚或事务未开启 */
    }
    throw mapConstraintError(error);
  }
}

export function rotateHostRow(db, id, tokenParts, rotatedAt) {
  try {
    db.prepare(
      `UPDATE hosts
          SET token_cipher = ?, token_hash = ?, token_hint = ?, last_rotated_at = ?, updated_at = ?
        WHERE id = ?`,
    ).run(tokenParts.cipher, tokenParts.hash, tokenParts.hint, rotatedAt, rotatedAt, id);
  } catch (error) {
    throw mapConstraintError(error);
  }
}

export function deleteHostRow(db, id) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM host_install_links WHERE host_id = ?').run(id);
    db.prepare('DELETE FROM host_samples WHERE host_id = ?').run(id);
    db.prepare('DELETE FROM hosts WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已经回滚或事务未开启 */
    }
    throw error;
  }
}

export function loadHostSeries(db, hostIds, nowMs) {
  const result = new Map();
  if (!hostIds.length) return result;
  const lastBucket = Math.floor(nowMs / BUCKET_MS);
  const firstBucketStart = (lastBucket - (BUCKET_COUNT - 1)) * BUCKET_MS;
  const placeholders = hostIds.map(() => '?').join(',');
  const windowRows = db
    .prepare(
      `SELECT host_id, received_ms, net_rx_total_bytes, net_tx_total_bytes
         FROM host_samples
        WHERE host_id IN (${placeholders}) AND received_ms >= ?
        ORDER BY host_id ASC, received_ms ASC, id ASC`,
    )
    .all(...hostIds, firstBucketStart - RATE_MAX_INTERVAL_MS);
  const tailRows = db
    .prepare(
      `SELECT host_id, received_ms, net_rx_total_bytes, net_tx_total_bytes
         FROM (
           SELECT host_id, received_ms, net_rx_total_bytes, net_tx_total_bytes,
                  ROW_NUMBER() OVER (PARTITION BY host_id ORDER BY received_ms DESC, id DESC) AS rn
             FROM host_samples
            WHERE host_id IN (${placeholders})
         )
        WHERE rn <= 2
        ORDER BY host_id ASC, received_ms ASC`,
    )
    .all(...hostIds);
  const windowByHost = groupByHost(windowRows);
  const tailByHost = groupByHost(tailRows);
  for (const hostId of hostIds) {
    result.set(
      hostId,
      buildSeriesEntry(
        windowByHost.get(hostId) || [],
        tailByHost.get(hostId) || [],
        firstBucketStart,
        lastBucket,
      ),
    );
  }
  return result;
}

export function toHostItem(row, nowMs, entry) {
  return {
    id: row.id,
    name: row.name,
    group: row.group_name,
    status: hostStatus(row.last_seen_ms, nowMs),
    tokenHint: maskHostToken(row.token_hint),
    expiresAt: row.expires_at || null,
    tags: parseTags(row.tags),
    lastSeenAt: row.last_seen_at || null,
    lastRotatedAt: row.last_rotated_at || null,
    agentVersion: row.last_agent_version || '',
    autoUpdate: row.auto_update === 1,
    alertEnabled: Number(row.alert_enabled) === 1,
    alertCpuPct: Number(row.alert_cpu_pct) || 90,
    alertMemoryPct: Number(row.alert_memory_pct) || 90,
    alertDiskPct: Number(row.alert_disk_pct) || 90,
    alertLoadPerCore: Number.isFinite(Number(row.alert_load_per_core))
      ? Number(row.alert_load_per_core)
      : 2,
    alertDurationMinutes: Number(row.alert_duration_minutes) || 5,
    lastUpgrade: parseLastUpgrade(row),
    rateUp: entry ? entry.rateUp : null,
    rateDown: entry ? entry.rateDown : null,
    last: parseLastSample(row.last_sample_json),
    series: entry ? entry.series : emptySeries(),
  };
}

export function recordHostReport(db, { hostRow, payload, receivedMs }) {
  const receivedAt = new Date(receivedMs).toISOString();
  const sampledAt = new Date(payload.ts * 1000).toISOString();
  const agentVersion =
    payload.agentVersion === undefined ? hostRow.last_agent_version || '' : payload.agentVersion;
  const upgrade = upgradeUpdate(payload.upgradeResult, receivedAt);
  db.exec('BEGIN IMMEDIATE');
  try {
    const sample = payload.sample;
    db.prepare(
      `INSERT INTO host_samples
         (host_id, sampled_at, received_ms, ts, cpu_pct, mem_total_bytes, mem_used_bytes,
          disk_total_bytes, disk_used_bytes, net_rx_total_bytes, net_tx_total_bytes,
          load1, load5, load15, uptime_seconds, ip)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      hostRow.id,
      sampledAt,
      receivedMs,
      payload.ts,
      sample.cpuPct,
      sample.memTotalBytes,
      sample.memUsedBytes,
      sample.diskTotalBytes,
      sample.diskUsedBytes,
      sample.netRxTotalBytes,
      sample.netTxTotalBytes,
      sample.load1,
      sample.load5,
      sample.load15,
      sample.uptimeSeconds,
      sample.ip,
    );
    db.prepare(
      `UPDATE hosts
          SET last_seen_at = ?, last_seen_ms = ?, last_ts = ?, last_sample_json = ?,
              last_agent_version = ?${upgrade.columns}
        WHERE id = ?`,
    ).run(
      receivedAt,
      receivedMs,
      payload.ts,
      JSON.stringify(payload.snapshot),
      agentVersion,
      ...upgrade.values,
      hostRow.id,
    );
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已经回滚或事务未开启 */
    }
    throw error;
  }
}

export function deleteHostSamplesOlderThan(db, cutoffMs) {
  const result = db.prepare('DELETE FROM host_samples WHERE received_ms < ?').run(cutoffMs);
  return Number(result.changes || 0);
}

export function countSamples(db, hostId) {
  return Number(
    db.prepare('SELECT COUNT(*) AS count FROM host_samples WHERE host_id = ?').get(hostId).count,
  );
}

export function serializeHostTags(row) {
  return parseTags(row?.tags);
}

export function createHostStore({ db }) {
  if (!db) throw new Error('createHostStore 需要 db');
  return {
    listHostRows: () => listHostRows(db),
    findHostRowById: (id) => findHostRowById(db, id),
    countHosts: () => countHosts(db),
    insertHostRow: (input) => insertHostRow(db, input),
    updateHostRow: (id, changes) => updateHostRow(db, id, changes),
    rotateHostRow: (id, parts, rotatedAt) => rotateHostRow(db, id, parts, rotatedAt),
    deleteHostRow: (id) => deleteHostRow(db, id),
    loadHostSeries: (ids, nowMs) => loadHostSeries(db, ids, nowMs),
    toHostItem: (row, nowMs, entry) => toHostItem(row, nowMs, entry),
    recordHostReport: (input) => recordHostReport(db, input),
    deleteHostSamplesOlderThan: (cutoff) => deleteHostSamplesOlderThan(db, cutoff),
    countSamples: (hostId) => countSamples(db, hostId),
    serializeHostTags: (row) => serializeHostTags(row),
  };
}
