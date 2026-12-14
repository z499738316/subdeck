/* 书源体检 CSV 导出（01 §6）：按 run_id 结果集、固定列序、防公式注入、200 行截断。 */
import { HttpError } from '../../../infra/errors.js';
import { bookSourceRunView } from '../check-run-view.js';
import { reasonLabel, statusLabel } from './constants.js';
import { buildBookSourceUniverse } from './universe.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { RunStateBase } from '../check-run-view.js';
import type { BookSourceCheckRow } from './rows.js';

const COLUMNS = [
  '合集',
  '书源名称',
  'host',
  '状态',
  '原因码',
  '原因说明',
  '探测级别',
  'L1 HTTP',
  'L2 HTTP',
  '耗时(ms)',
  '最近检查时间',
];
const MAX_ROWS = 200;
const STATUS_VALUES = new Set(['all', 'pass', 'suspect', 'unknown']);

function cleanHost(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`;
  try {
    return new URL(candidate).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function csvCell(value: unknown): string {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function csvLine(values: unknown[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

function safeRunId(value: unknown): string {
  const cleaned = String(value ?? '').replace(/[^A-Za-z0-9._-]/g, '');
  return cleaned || 'run';
}

function filenameFor(runId: unknown, now: number): string {
  const beijing = new Date(now + 8 * 3600 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  const stamp = `${beijing.getUTCFullYear()}${pad(beijing.getUTCMonth() + 1)}${pad(
    beijing.getUTCDate(),
  )}-${pad(beijing.getUTCHours())}${pad(beijing.getUTCMinutes())}`;
  return `book-source-checks-${safeRunId(runId)}-${stamp}.csv`;
}

function collectionNamesFor(db: PlatformDatabase): Map<string, string> {
  const universe = buildBookSourceUniverse(db, {
    resourceIds: null,
    includeDisabledResources: true,
  });
  const map = new Map();
  for (const entry of universe.sources) {
    map.set(
      entry.hash,
      entry.collections
        .map((collection) => collection.name)
        .filter(Boolean)
        .join('、'),
    );
  }
  return map;
}

function rowValues(row: BookSourceCheckRow, collections: Map<string, string>): string[] {
  return [
    collections.get(row.source_hash) || row.source_group || '',
    row.source_name || '',
    cleanHost(row.host || row.l2_host),
    statusLabel(row.status),
    row.reason_code || '',
    reasonLabel(row.reason_code),
    row.probe_level || 'site',
    Number(row.http_status_l1) ? String(row.http_status_l1) : '',
    Number(row.http_status_l2) ? String(row.http_status_l2) : '',
    String(Number(row.elapsed_ms) || 0),
    row.checked_at || '',
  ];
}

export function exportBookSourceRun({
  db,
  clock = Date.now,
}: {
  db?: PlatformDatabase;
  clock?: () => number;
} = {}): (
  run: { run_id?: string | null },
  options?: { status?: string; state?: RunStateBase | null },
) => { csv: string; rows: number; truncated: boolean; disposition: string } {
  if (!db) throw new Error('导出需要 db');
  return function exportRun(run, { status = 'all', state = null } = {}) {
    const view = bookSourceRunView(run, state);
    if (view.status === 'queued' || view.status === 'running') {
      throw new HttpError(409, '作业尚未结束，不能导出', {
        code: 'check_run_not_finished',
        details: { status: view.status },
      });
    }
    if (!STATUS_VALUES.has(status)) {
      throw new HttpError(422, '请求参数校验未通过', {
        code: 'validation_failed',
        fieldErrors: [{ path: 'query.status', message: '必须是 all/pass/suspect/unknown' }],
      });
    }
    const params: string[] = [];
    const where = ['run_id = ?'];
    params.push(String(run.run_id));
    if (status !== 'all') {
      where.push('status = ?');
      params.push(status);
    }
    const rows = db
      .prepare(
        `SELECT * FROM book_source_checks WHERE ${where.join(' AND ')}
         ORDER BY checked_at ASC, id ASC LIMIT ?`,
      )
      .all(...params, MAX_ROWS + 1) as BookSourceCheckRow[];
    if (!rows.length) {
      throw new HttpError(409, '没有可导出的体检结果', { code: 'export_empty' });
    }
    const truncated = rows.length > MAX_ROWS;
    const output = rows.slice(0, MAX_ROWS);
    const collections = collectionNamesFor(db);
    let csv = '﻿';
    csv += csvLine(COLUMNS);
    for (const row of output) csv += csvLine(rowValues(row, collections));
    return {
      csv,
      rows: output.length,
      truncated,
      disposition: `attachment; filename="${filenameFor(run.run_id, clock())}"`,
    };
  };
}

export { COLUMNS, MAX_ROWS };
