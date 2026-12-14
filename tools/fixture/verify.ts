// 生成后自检：结构/行数/FK/敏感扫描/密文可解性/源值残留/未声明列。
// 输出库只遍历一次（output-scan），耗时/进度只包含阶段名、行数、cells 与计数。
import type { Database } from 'node:sqlite';
import { HASH_COLUMNS, TABLE_NAMES } from './constants.ts';
import type { ScanCounts } from './scan.ts';
import { addScanHits, emptyScan, scanDatabase, scanManifestText, scanTextValues } from './scan.ts';
import { buildSensitiveMatchers, countSensitiveEquality } from './sensitive-equality.ts';
import { scanOutputDatabase } from './output-scan.ts';

export { addScanHits, emptyScan, scanDatabase, scanManifestText };

export interface FixtureVerifyResult {
  ok: boolean;
  errors: string[];
  row_counts: Record<string, number>;
  source_row_counts: Record<string, number>;
  table_count: number;
  integrity_check: string;
  foreign_key_check: number;
  scan: ScanCounts;
  undeclared_columns: number;
  undeclared_dirty_values: number;
  sensitive_equality_hits: number;
  sensitive_equality_columns: Array<{ table: string; column: string; count: number }>;
  profile?: {
    timings_ms: Record<string, number>;
    stats: { rows: number; text_cells: number; [key: string]: unknown };
    token_counts?: Record<string, number> | undefined;
  };
}

export function collectRowCounts(db: Database): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of TABLE_NAMES) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM "${table.replace(/"/g, '""')}"`).get();
    if (!row) throw new Error(`无法读取表 ${table} 的行数`);
    counts[table] = Number(row.n);
  }
  return counts;
}

export function collectSchemaObjects(
  db: Database,
): Array<{ type: unknown; name: unknown; sql: string }> {
  return db
    .prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE type IN ('index','trigger') AND name NOT LIKE 'sqlite_%' ORDER BY type, name",
    )
    .all()
    .map((row) => ({ type: row.type, name: row.name, sql: String(row.sql || '') }));
}

export function countBusinessTables(db: Database): {
  names: unknown[];
  count: number;
  expected: string[];
} {
  const rows = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  const names = rows.map((row) => row.name);
  return { names, count: names.length, expected: TABLE_NAMES.slice().sort() };
}

function metadataChecks({
  sourceDb,
  outputDb,
  sourceShaBefore,
  sourceShaAfter,
}: {
  sourceDb: Database;
  outputDb: Database;
  sourceShaBefore: unknown;
  sourceShaAfter: unknown;
}): {
  errors: string[];
  table_count: number;
  source_counts: Record<string, number>;
  integrity_check: string;
  foreign_key_check: number;
} {
  const errors: string[] = [];
  const tables = countBusinessTables(outputDb);
  if (tables.count !== TABLE_NAMES.length || tables.names.join(',') !== tables.expected.join(',')) {
    errors.push('业务表数量或表名与预期不一致');
  }
  const sourceCounts = collectRowCounts(sourceDb);
  const integrity = outputDb.prepare('PRAGMA integrity_check').get();
  const integrityValue = String(Object.values(integrity || {})[0] ?? '');
  if (integrityValue !== 'ok') errors.push('输出库 integrity_check 非 ok');
  const foreignKeys = outputDb.prepare('PRAGMA foreign_key_check').all().length;
  if (foreignKeys !== 0) errors.push('输出库 foreign_key_check 非 0');
  const sourceObjects = JSON.stringify(collectSchemaObjects(sourceDb));
  const outputObjects = JSON.stringify(collectSchemaObjects(outputDb));
  if (sourceObjects !== outputObjects) errors.push('索引/触发器 SQL 与源不一致');
  if (sourceShaBefore && sourceShaAfter && sourceShaBefore !== sourceShaAfter) {
    errors.push('源库 SHA256 发生变化');
  }
  return {
    errors,
    table_count: tables.count,
    source_counts: sourceCounts,
    integrity_check: integrityValue,
    foreign_key_check: foreignKeys,
  };
}

export interface VerifyFixtureOptions {
  sourceDb: Database;
  outputDb: Database;
  key: Buffer;
  sourceShaBefore?: unknown;
  sourceShaAfter?: unknown;
  profile?: boolean;
  onProgress?: ((progress: { rows: number; table: string }) => void) | null;
}

export function verifyFixture({
  sourceDb,
  outputDb,
  key,
  sourceShaBefore,
  sourceShaAfter,
  profile = false,
  onProgress = null,
}: VerifyFixtureOptions): FixtureVerifyResult {
  const startedAt = Date.now();
  const timings: Record<string, number> = {};
  const metaStarted = Date.now();
  const meta = metadataChecks({ sourceDb, outputDb, sourceShaBefore, sourceShaAfter });
  const errors = [...meta.errors];
  timings.metadata = Date.now() - metaStarted;
  const tokensStarted = Date.now();
  const matchers: ReturnType<typeof buildSensitiveMatchers> = buildSensitiveMatchers(sourceDb);
  timings.source_tokens = Date.now() - tokensStarted;
  const scanStarted = Date.now();
  const output = scanOutputDatabase({ db: outputDb, key, matchers, onProgress });
  timings.output_scan = Date.now() - scanStarted;
  timings.total = Date.now() - startedAt;
  const scan = output.scan;
  const outputCounts = output.row_counts;
  for (const table of TABLE_NAMES) {
    if (meta.source_counts[table] !== outputCounts[table]) errors.push(`行数不一致：${table}`);
  }
  if (scan.hits !== 0) errors.push('敏感扫描命中非 0');
  if (output.undeclared_dirty !== 0) errors.push('未声明列存在未清空值');
  if (output.sensitive_equality_hits !== 0) errors.push('源敏感值残留命中非 0');
  const report: FixtureVerifyResult = {
    ok: errors.length === 0,
    errors,
    row_counts: outputCounts,
    source_row_counts: meta.source_counts,
    table_count: meta.table_count,
    integrity_check: meta.integrity_check,
    foreign_key_check: meta.foreign_key_check,
    scan,
    undeclared_columns: output.undeclared_columns,
    undeclared_dirty_values: output.undeclared_dirty,
    sensitive_equality_hits: output.sensitive_equality_hits,
    sensitive_equality_columns: output.sensitive_equality_columns,
  };
  if (profile) {
    report.profile = {
      timings_ms: timings,
      stats: output.stats,
      token_counts: matchers.token_counts,
    };
  }
  return report;
}

// 兼容旧调用：仅返回命中计数。
export function countSensitiveEqualityHits(sourceDb: Database, outputDb: Database): number {
  return countSensitiveEquality(sourceDb, outputDb).hits;
}

// 供 fixture-snapshot 在写 manifest 前复核文本片段。
export function scanText(text: string): ReturnType<typeof addScanHits> {
  const scan = emptyScan();
  scanTextValues(text, scan, { skipLongHex: true, structured: false });
  return addScanHits(scan);
}

export { HASH_COLUMNS };
