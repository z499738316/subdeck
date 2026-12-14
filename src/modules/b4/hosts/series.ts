import type { SqlRow } from '../../../types/db.js';
import { UPGRADE_ERROR_CODES } from '../../monitor-hosts/validation.js';

/*
 * 3.0-B4 主机视图派生（纯函数）：最后快照、升级结果、状态判定、速率与 60 分钟桶。
 * 与 SQL 解耦，-store 只负责查询与写入。
 */

export const HOST_ONLINE_WINDOW_MS = 120_000;
export const BUCKET_MS = 60_000;
export const BUCKET_COUNT = 60;
export const RATE_MIN_INTERVAL_MS = 15_000;
export const RATE_MAX_INTERVAL_MS = 300_000;

export interface LastUpgrade {
  result: 'success' | 'failed';
  from: string;
  to: string;
  at: string;
  error: string;
}

export interface LastSample {
  cpuPct: number;
  cpuCores: number | null;
  memTotalBytes: number;
  memUsedBytes: number;
  diskTotalBytes: number;
  diskUsedBytes: number;
  netRxTotalBytes: number;
  netTxTotalBytes: number;
  load1: number;
  load5: number;
  load15: number;
  uptimeSeconds: number;
  os: string;
  osVersion: string;
  arch: string;
  ip: string;
  virt: string | null;
  latencyMs: number | null;
  packetLossPct: number | null;
}

export interface SampleRate {
  up: number | null;
  down: number | null;
}

/** 窗口/尾采样查询行（host_samples 只取这四个列）。 */
export interface SeriesRow extends SqlRow {
  host_id: number;
  received_ms: number;
  net_rx_total_bytes: number;
  net_tx_total_bytes: number;
}

export interface HostSeries {
  down: (number | null)[];
  up: (number | null)[];
}

export interface SeriesEntry {
  rateDown: number | null;
  rateUp: number | null;
  series: HostSeries;
}

interface BucketEntry {
  sum: number;
  count: number;
}

type HostStatus = 'pending' | 'online' | 'offline';

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function parseTags(text: unknown): string[] {
  if (typeof text !== 'string' || !text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

const UPGRADE_VERSION_PATTERN = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

export function parseLastUpgrade(row: SqlRow): LastUpgrade | null {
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

export function parseLastSample(text: unknown): LastSample | null {
  if (typeof text !== 'string' || !text) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  // JSON.parse 结果在对象/数组守卫后按列形状接收；字段仍逐个 typeof/Number.isFinite 归一。
  const number = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const nullable = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
  const textValue = (value: unknown) => (typeof value === 'string' ? value : '');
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

export function hostStatus(lastSeenMs: number, nowMs: number): HostStatus {
  if (!lastSeenMs) return 'pending';
  return nowMs - lastSeenMs <= HOST_ONLINE_WINDOW_MS ? 'online' : 'offline';
}

export function sampleRate(older: SeriesRow, newer: SeriesRow): SampleRate {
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

export function groupByHost(rows: SeriesRow[]): Map<number, SeriesRow[]> {
  const grouped = new Map<number, SeriesRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.host_id);
    if (list) list.push(row);
    else grouped.set(row.host_id, [row]);
  }
  return grouped;
}

export function accumulate(buckets: Map<number, BucketEntry>, bucket: number, value: number): void {
  const entry = buckets.get(bucket);
  if (entry) {
    entry.sum += value;
    entry.count += 1;
  } else {
    buckets.set(bucket, { sum: value, count: 1 });
  }
}

export function fillBuckets(
  buckets: Map<number, BucketEntry>,
  lastBucket: number,
): (number | null)[] {
  const series: (number | null)[] = new Array(BUCKET_COUNT).fill(null);
  for (const [bucket, entry] of buckets) {
    const index = BUCKET_COUNT - 1 - (lastBucket - bucket);
    if (index >= 0 && index < BUCKET_COUNT) series[index] = round1(entry.sum / entry.count);
  }
  return series;
}

export function emptySeries(): HostSeries {
  return { down: new Array(BUCKET_COUNT).fill(null), up: new Array(BUCKET_COUNT).fill(null) };
}

/** 由窗口采样（含速率基准）与最近两条尾采样生成速率 + 60 桶曲线。 */
export function buildSeriesEntry(
  window: SeriesRow[],
  tail: SeriesRow[],
  firstBucketStart: number,
  lastBucket: number,
): SeriesEntry {
  const rates: (SampleRate | null)[] = new Array(window.length).fill(null);
  for (let index = 1; index < window.length; index += 1) {
    rates[index] = sampleRate(window[index - 1], window[index]);
  }
  const downBuckets = new Map<number, BucketEntry>();
  const upBuckets = new Map<number, BucketEntry>();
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
