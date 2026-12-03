import { db } from '../../db.js';
import { HttpError } from '../../errors.js';
import { maskHostToken } from './token.js';
import { hostNameKey, UPGRADE_ERROR_CODES } from './validation.js';

/*
 * 主机与采样的 SQLite 存取层。
 *
 * - hosts 行是管理字段 + token 密文/哈希/提示 + 最后状态摘要；
 * - host_samples 只存核心指标（不含 cpu_cores/virt/latency/packet_loss，它们只进
 *   last_sample_json），保留 24 小时，每天约 1.15 万条；
 * - 列表状态以服务端接收时间 last_seen_ms 判定；速率用最近两条采样的累计字节差；
 *   曲线为最近 60 个 1 分钟桶（当前分钟为最后一桶），缺失桶为 null。
 */

export const HOST_ONLINE_WINDOW_MS = 120_000;
const BUCKET_MS = 60_000;
const BUCKET_COUNT = 60;
const RATE_MIN_INTERVAL_MS = 15_000;
const RATE_MAX_INTERVAL_MS = 300_000;

function round1(value) {
  return Math.round(value * 10) / 10;
}

function parseTags(text) {
  if (typeof text !== 'string' || !text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

const UPGRADE_VERSION_PATTERN = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

/**
 * 最近升级结果（2.9.0）：只读白名单列，版本/时间/枚举损坏一律视为无记录或
 * 通用未知；不存也不回显原始文本、URL、响应体。
 */
function parseLastUpgrade(row) {
  const result = row?.last_upgrade_status;
  if (result !== 'success' && result !== 'failed') return null;
  const from = typeof row.last_upgrade_from === 'string' ? row.last_upgrade_from : '';
  const to = typeof row.last_upgrade_to === 'string' ? row.last_upgrade_to : '';
  if (!UPGRADE_VERSION_PATTERN.test(from) || !UPGRADE_VERSION_PATTERN.test(to)) return null;
  const rawError = typeof row.last_upgrade_error === 'string' ? row.last_upgrade_error : '';
  const error = result === 'failed' && UPGRADE_ERROR_CODES.has(rawError) ? rawError : '';
  const rawAt = typeof row.last_upgrade_at === 'string' ? row.last_upgrade_at : '';
  const at = rawAt && !Number.isNaN(Date.parse(rawAt)) ? rawAt : '';
  return { result, from, to, at, error };
}

export function serializeHostTags(row) {
  return parseTags(row?.tags);
}

function parseLastSample(text) {
  if (typeof text !== 'string' || !text) return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  const nullable = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const textValue = (value) => (typeof value === 'string' ? value : '');
  return {
    cpuPct: number(raw.cpuPct),
    cpuCores: nullable(raw.cpuCores),
    memTotalBytes: number(raw.memTotalBytes),
    memUsedBytes: number(raw.memUsedBytes),
    diskTotalBytes: number(raw.diskTotalBytes),
    diskUsedBytes: number(raw.diskUsedBytes),
    netRxTotalBytes: number(raw.netRxTotalBytes),
    netTxTotalBytes: number(raw.netTxTotalBytes),
    load1: number(raw.load1),
    load5: number(raw.load5),
    load15: number(raw.load15),
    uptimeSeconds: number(raw.uptimeSeconds),
    os: textValue(raw.os),
    osVersion: textValue(raw.osVersion),
    arch: textValue(raw.arch),
    ip: textValue(raw.ip),
    virt: typeof raw.virt === 'string' ? raw.virt : null,
    latencyMs: nullable(raw.latencyMs),
    packetLossPct: nullable(raw.packetLossPct),
  };
}

export function hostStatus(lastSeenMs, nowMs) {
  if (!lastSeenMs) return 'pending';
  return nowMs - lastSeenMs <= HOST_ONLINE_WINDOW_MS ? 'online' : 'offline';
}

function sampleRate(older, newer) {
  const interval = newer.received_ms - older.received_ms;
  if (interval < RATE_MIN_INTERVAL_MS || interval > RATE_MAX_INTERVAL_MS) {
    return { up: null, down: null };
  }
  const receivedDelta = newer.net_rx_total_bytes - older.net_rx_total_bytes;
  const sentDelta = newer.net_tx_total_bytes - older.net_tx_total_bytes;
  return {
    down: receivedDelta >= 0 ? round1((receivedDelta * 1000) / interval) : null,
    up: sentDelta >= 0 ? round1((sentDelta * 1000) / interval) : null,
  };
}

function groupByHost(rows) {
  const grouped = new Map();
  for (const row of rows) {
    const list = grouped.get(row.host_id);
    if (list) list.push(row);
    else grouped.set(row.host_id, [row]);
  }
  return grouped;
}

function accumulate(buckets, bucket, value) {
  const entry = buckets.get(bucket);
  if (entry) {
    entry.sum += value;
    entry.count += 1;
  } else {
    buckets.set(bucket, { sum: value, count: 1 });
  }
}

function fillBuckets(buckets, lastBucket) {
  const series = new Array(BUCKET_COUNT).fill(null);
  for (const [bucket, entry] of buckets) {
    const index = BUCKET_COUNT - 1 - (lastBucket - bucket);
    if (index >= 0 && index < BUCKET_COUNT) series[index] = round1(entry.sum / entry.count);
  }
  return series;
}

function emptySeries() {
  return { down: new Array(BUCKET_COUNT).fill(null), up: new Array(BUCKET_COUNT).fill(null) };
}

function buildSeriesEntry(window, tail, firstBucketStart, lastBucket) {
  const rates = new Array(window.length).fill(null);
  for (let index = 1; index < window.length; index += 1) {
    rates[index] = sampleRate(window[index - 1], window[index]);
  }
  const downBuckets = new Map();
  const upBuckets = new Map();
  for (let index = 0; index < window.length; index += 1) {
    const sample = window[index];
    if (sample.received_ms < firstBucketStart) continue;
    const rate = rates[index];
    if (!rate) continue;
    const bucket = Math.floor(sample.received_ms / BUCKET_MS);
    if (rate.down !== null) accumulate(downBuckets, bucket, rate.down);
    if (rate.up !== null) accumulate(upBuckets, bucket, rate.up);
  }
  const latest = tail.length >= 2 ? sampleRate(tail[tail.length - 2], tail[tail.length - 1]) : null;
  return {
    rateDown: latest ? latest.down : null,
    rateUp: latest ? latest.up : null,
    series: {
      down: fillBuckets(downBuckets, lastBucket),
      up: fillBuckets(upBuckets, lastBucket),
    },
  };
}

/**
 * 批量计算速率与 60 分钟曲线。
 * 窗口外多取 300 秒，保证第一个桶的速率能拿到前一条基准采样。
 */
export function loadHostSeries(hostIds, nowMs) {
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
    lastUpgrade: parseLastUpgrade(row),
    rateUp: entry ? entry.rateUp : null,
    rateDown: entry ? entry.rateDown : null,
    last: parseLastSample(row.last_sample_json),
    series: entry ? entry.series : emptySeries(),
  };
}

function mapConstraintError(error) {
  const message = String(error?.message || '');
  if (message.includes('UNIQUE constraint failed: hosts.name_key')) {
    return new HttpError(400, '主机名称已存在');
  }
  if (message.includes('UNIQUE constraint failed: hosts.token_hash')) {
    return new HttpError(500, '生成主机凭据失败，请重试');
  }
  return error;
}

export function listHostRows() {
  return db.prepare('SELECT * FROM hosts ORDER BY id ASC').all();
}

export function findHostRowById(id) {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return db.prepare('SELECT * FROM hosts WHERE id = ?').get(id) || null;
}

export function insertHostRow({ name, group, expiresAt, tags, tokenParts }) {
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
    return findHostRowById(Number(result.lastInsertRowid));
  } catch (error) {
    throw mapConstraintError(error);
  }
}

export function updateHostRow(id, changes) {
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
  assignments.push('updated_at = ?');
  values.push(new Date().toISOString(), id);
  try {
    db.prepare(`UPDATE hosts SET ${assignments.join(', ')} WHERE id = ?`).run(...values);
  } catch (error) {
    throw mapConstraintError(error);
  }
}

export function rotateHostRow(id, tokenParts, rotatedAt) {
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

/** 显式事务删除主机与其全部采样；不依赖未声明的级联行为。 */
export function deleteHostRow(id) {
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

function upgradeUpdate(upgrade, receivedAt) {
  if (!upgrade) return { columns: '', values: [] };
  return {
    columns:
      ', last_upgrade_status = ?, last_upgrade_from = ?, last_upgrade_to = ?,' +
      ' last_upgrade_error = ?, last_upgrade_at = ?',
    values: [upgrade.status, upgrade.from, upgrade.to, upgrade.error, receivedAt],
  };
}

function insertHostSample(hostRow, payload, sampledAt, receivedMs) {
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
}

/** 采样 + 最后状态摘要同一事务写入；失败不留下半条数据。 */
export function recordHostReport({ hostRow, payload, receivedMs }) {
  const receivedAt = new Date(receivedMs).toISOString();
  const sampledAt = new Date(payload.ts * 1000).toISOString();
  const agentVersion =
    payload.agentVersion === undefined ? hostRow.last_agent_version || '' : payload.agentVersion;
  const upgrade = upgradeUpdate(payload.upgradeResult, receivedAt);
  db.exec('BEGIN IMMEDIATE');
  try {
    insertHostSample(hostRow, payload, sampledAt, receivedMs);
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

export function deleteHostSamplesOlderThan(cutoffMs) {
  const result = db.prepare('DELETE FROM host_samples WHERE received_ms < ?').run(cutoffMs);
  return Number(result.changes || 0);
}
