// S6-Opt-3 查询基准的 SQL 模板与参数构造（纯函数；与 scripts/perf-query-bench.mjs 同口径）。
// SQL 形状对齐生产日志列表/统计查询；插值只有固定列清单，所有值走 ? 绑定。
import { SYNTHETIC_NOW } from './perf-synthetic-data.js';

export const TZ_MINUTES = 480;
const LIST_COLUMNS = `id, created_at, kind, target_type, target_id, target_name, slug,
  variant, method, path, status, bytes, duration_ms, ip, user_agent,
  model, upstream_model, input_tokens, output_tokens, is_stream, first_byte_ms, detail`;
const LIST_SQL = `SELECT ${LIST_COLUMNS} FROM access_logs WHERE kind = ? AND created_at >= ?
  ORDER BY created_at DESC, id DESC LIMIT ?`;
const LIST_DEEP_SQL = `${LIST_SQL} OFFSET ?`;
const LIST_ANY_SQL = `SELECT ${LIST_COLUMNS} FROM access_logs WHERE created_at >= ?
  ORDER BY created_at DESC, id DESC LIMIT ?`;
const COUNT_SQL = 'SELECT COUNT(*) AS n FROM access_logs WHERE kind = ? AND created_at >= ?';
const TOTALS_SQL = `SELECT COUNT(*) AS requests, COALESCE(SUM(bytes), 0) AS bytes,
  COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
  COUNT(DISTINCT target_type || ':' || COALESCE(target_id, -1)) AS targets,
  COALESCE(SUM(CASE WHEN kind = 'ai' THEN 1 ELSE 0 END), 0) AS ai_requests
  FROM access_logs WHERE created_at >= ?`;
// 生产 AI_TOTALS_SQL 的列更多，但 WHERE 与扫描形状相同；这里保留代表列以测同一计划。
const AI_TOTALS_SQL = `SELECT COUNT(*) AS requests,
  COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens,
  COALESCE(SUM(CASE WHEN is_stream = 1 THEN 1 ELSE 0 END), 0) AS stream_requests,
  COALESCE(AVG(CASE WHEN first_byte_ms > 0 THEN first_byte_ms END), 0) AS avg_first_byte_ms
  FROM access_logs WHERE created_at >= ? AND kind = 'ai'`;
const TARGET_SQL = `SELECT ${LIST_COLUMNS} FROM access_logs
  WHERE target_type = ? AND target_id = ?
  ORDER BY created_at DESC, id DESC LIMIT 10`;
const RESOURCES_SQL = "SELECT id, slug, name FROM resources WHERE kind = 'ai_model'";
const OVERLAY_SQL = `SELECT ${LIST_COLUMNS}, COUNT(*) OVER() AS total FROM access_logs
  WHERE kind = ? AND created_at >= ? ORDER BY created_at DESC, id DESC LIMIT ?`;
const OVERLAY_DEEP_SQL = `${OVERLAY_SQL} OFFSET ?`;

function windowStartIso(range, now, tzMinutes) {
  const wall = new Date(now + tzMinutes * 60_000);
  if (range === '24h') wall.setUTCHours(wall.getUTCHours() - 23, 0, 0, 0);
  else {
    wall.setUTCHours(0, 0, 0, 0);
    wall.setUTCDate(wall.getUTCDate() - ((range === '7d' ? 7 : 30) - 1));
  }
  return new Date(wall.getTime() - tzMinutes * 60_000).toISOString();
}

export function buildQueryDefinitions({ now = SYNTHETIC_NOW, tzMinutes = TZ_MINUTES } = {}) {
  const since7d = windowStartIso('7d', now, tzMinutes);
  const since30d = windowStartIso('30d', now, tzMinutes);
  return [
    { id: 'Q1', label: '列表首页 kind=ai 7d', sql: LIST_SQL, params: ['ai', since7d, 50] },
    {
      id: 'Q2',
      label: '列表深页 OFFSET 2000',
      sql: LIST_DEEP_SQL,
      params: ['ai', since7d, 50, 2000],
    },
    { id: 'Q3', label: '无 kind 首页 7d', sql: LIST_ANY_SQL, params: [since7d, 50] },
    { id: 'Q4', label: '列表 COUNT kind=ai 7d', sql: COUNT_SQL, params: ['ai', since7d] },
    { id: 'Q5', label: '流量 totals 30d', sql: TOTALS_SQL, params: [since30d] },
    { id: 'Q6', label: 'AI totals 30d', sql: AI_TOTALS_SQL, params: [since30d] },
    { id: 'Q7', label: 'target 查询', sql: TARGET_SQL, params: ['ai_model', 1] },
    { id: 'A2', label: 'COUNT(*) OVER() 首页', sql: OVERLAY_SQL, params: ['ai', since7d, 50] },
    {
      id: 'A2-deep',
      label: 'COUNT(*) OVER() 深页',
      sql: OVERLAY_DEEP_SQL,
      params: ['ai', since7d, 50, 2000],
    },
    { id: 'A4', label: 'resources 解析查询', sql: RESOURCES_SQL, params: [] },
  ];
}
