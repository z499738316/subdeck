import { openReadOnly, tableExists } from './migration-util.js';

/*
 * P8-R3 一次性重随机标记：settings.slug_rerandom_marker（JSON v1）。
 *
 * 标记只允许包含版本、时间、run_id、git head、forced、报告路径与对象计数；
 * 不得写入任何 slug、Token、密钥。内容损坏时 fail-safe 视为已执行，
 * 避免无 force 的 report/apply 在未知状态下再次改写全部链接。
 */

export const RERANDOM_MARKER_KEY = 'slug_rerandom_marker';
export const RERANDOM_MARKER_SCHEMA = 'subdeck.slug-rerandom-marker';
export const RERANDOM_MARKER_VERSION = 1;
export const RERANDOM_ALREADY_APPLIED = 'SLUG_RERANDOM_ALREADY_APPLIED';

const ABSENT = Object.freeze({
  present: false,
  valid: false,
  corrupt: false,
  raw: '',
  parsed: null,
});

function parseMarker(raw) {
  if (typeof raw !== 'string' || raw === '') return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.schema !== RERANDOM_MARKER_SCHEMA) return null;
  if (parsed.version !== RERANDOM_MARKER_VERSION) return null;
  if (typeof parsed.applied_at !== 'string' || !parsed.applied_at) return null;
  if (typeof parsed.run_id !== 'string' || !parsed.run_id) return null;
  if (typeof parsed.git_head !== 'string') return null;
  if (typeof parsed.forced !== 'boolean') return null;
  if (typeof parsed.report_file !== 'string') return null;
  const summary = parsed.summary;
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return null;
  if (!Number.isInteger(summary.objects) || summary.objects < 0) return null;
  return parsed;
}

/** 读取标记；表不存在时视为未执行。内容无法解析时 corrupt=true、present=true。 */
export function readRerandomMarker(db) {
  if (!tableExists(db, 'settings')) return ABSENT;
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(RERANDOM_MARKER_KEY);
  if (!row) return ABSENT;
  const raw = String(row.value ?? '');
  const parsed = parseMarker(raw);
  return { present: true, valid: Boolean(parsed), corrupt: !parsed, raw, parsed };
}

export function readRerandomMarkerForPath(dbPath) {
  const db = openReadOnly(dbPath);
  try {
    return readRerandomMarker(db);
  } finally {
    db.close();
  }
}

export function buildRerandomMarker({ appliedAt, runId, gitHead, forced, reportFile, objects }) {
  return {
    schema: RERANDOM_MARKER_SCHEMA,
    version: RERANDOM_MARKER_VERSION,
    applied_at: appliedAt,
    run_id: runId,
    git_head: gitHead,
    forced,
    report_file: reportFile,
    summary: { objects },
  };
}

/** 标记存在（合法或损坏）且未显式 force 时拒绝 report/apply。 */
export function assertRerandomAllowed(marker, { force = false } = {}) {
  if (!marker.present || force) return;
  const error = new Error(
    `${RERANDOM_ALREADY_APPLIED}: 该数据库已执行 P8-R3 全量重随机；再次执行必须显式 --force-rerandom`,
  );
  error.code = RERANDOM_ALREADY_APPLIED;
  throw error;
}

/** 只输出状态元数据，不含 slug/Token/密钥。 */
export function markerStatus(marker) {
  if (!marker.present) return { marker_present: false, marker_valid: false };
  return {
    marker_present: true,
    marker_valid: marker.valid,
    marker_applied_at: marker.parsed?.applied_at || '',
    marker_run_id: marker.parsed?.run_id || '',
    marker_forced: marker.parsed?.forced ?? false,
    marker_objects: marker.parsed?.summary?.objects ?? 0,
  };
}

export function writeRerandomMarker(db, marker) {
  const value = JSON.stringify(marker);
  const result = db
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(RERANDOM_MARKER_KEY, value);
  if (Number(result.changes) !== 1) throw new Error('重随机标记写入未命中：settings');
  return value;
}
