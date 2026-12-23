/* 备份 bundle 只读校验（20261221132344-备份校验脚本固化，供 scripts/db-backup-verify.ts 使用）。
 *
 * manifest 认可在 backup-verify-manifest.ts（与 db-restore 同口径 + 必备字段齐全），文件级校验与输出卫生助手在
 * backup-verify-files.ts；表清单与行数统计复用 backup.ts 导出（不建第二事实来源）；DB 以 immutable 只读打开，
 * 不创建 -wal/-shm/-journal。
 * 失败逐项收集不短路：integrity_check / foreign_key_check / 行数 / 迁移各自独立捕获——node:sqlite 下
 * integrity_check 对页级损坏会直接抛 SQLITE_CORRUPT 而非返回报告行，同样记为 integrity 非 ok。
 * 所有失败项经 pushIssue 剥离控制字符；输出不含绝对路径、密钥值与密钥文件 SHA256。
 */
import path from 'node:path';
import { tableCounts } from './backup.js';
import type { BackupManifest, MigrationRow } from './backup.js';
import { isPlainObject, readManifestStrict } from './backup-verify-manifest.js';
import {
  fsErrorCode,
  isSimpleFileName,
  oneLine,
  probeFile,
  pushIssue,
  sanitize,
  sqliteMessage,
  verifyChecksumsFile,
  verifySecretKey,
} from './backup-verify-files.js';
import { openImmutableSnapshot } from './database-file.js';
import { sha256File } from './crypto.js';
import { PlatformError } from './errors.js';
import type { PlatformDatabase } from '../types/db.js';
import type { VerifyIssue } from './backup-verify-files.js';

export { oneLine, sanitize } from './backup-verify-files.js';
export type { VerifyIssue } from './backup-verify-files.js';

export type VerifyAssertion =
  { kind: 'expect-table'; table: string } | { kind: 'min-rows'; table: string; min: number };

export type VerifyOptions = { bundleDir: string; assertions?: VerifyAssertion[] };

/** 快照检查结果；row_counts / migrations 为 null 表示该步因库损坏无法读取（已记失败项）。 */
export type VerifySnapshotReport = {
  integrity: string;
  foreign_keys: string;
  row_counts: Record<string, number> | null;
  migrations: MigrationRow[] | null;
};

export type VerifySummary = {
  bundle: string;
  ok: boolean;
  issues: VerifyIssue[];
  manifest_ok: boolean;
  db_ok: boolean;
  snapshot: VerifySnapshotReport | null;
  key_present: boolean | null;
  key_ok: boolean | null;
  sums_ok: boolean;
  sums_entries: number;
  assertions_ok: boolean | null;
};

/** DB 文件与 manifest 对账（字节数 + SHA256）；文件存在且为普通文件时返回路径供快照检查继续。 */
function verifyDatabaseFile(
  bundleDir: string,
  database: BackupManifest['database'],
  issues: VerifyIssue[],
): string | null {
  if (!isSimpleFileName(database?.file)) {
    pushIssue(issues, 'VERIFY_DATABASE_INVALID', 'manifest 数据库文件名非法');
    return null;
  }
  const dbPath = path.join(bundleDir, database.file);
  const probe = probeFile(dbPath);
  if ('problem' in probe) {
    if (probe.problem === 'missing') {
      pushIssue(issues, 'VERIFY_DATABASE_MISSING', '备份数据库文件缺失');
    } else if (probe.problem === 'invalid') {
      pushIssue(issues, 'VERIFY_DATABASE_INVALID', '备份数据库不是普通文件');
    } else {
      pushIssue(issues, 'VERIFY_DATABASE_UNREADABLE', `备份数据库不可读（${probe.code}）`);
    }
    return null;
  }
  if (Number(database.size) !== probe.stat.size) {
    pushIssue(issues, 'VERIFY_DATABASE_TAMPERED', '备份数据库字节数与 manifest 不一致');
  }
  try {
    if (sha256File(dbPath) !== database.sha256) {
      pushIssue(issues, 'VERIFY_DATABASE_TAMPERED', '备份数据库 SHA256 与 manifest 不一致');
    }
  } catch (err) {
    pushIssue(issues, 'VERIFY_DATABASE_UNREADABLE', `备份数据库不可读（${fsErrorCode(err)}）`);
  }
  return dbPath;
}

/** PRAGMA integrity_check：单行 ok 才通过；多行报告或抛 SQLITE_CORRUPT 均为非 ok。 */
function readIntegrity(db: PlatformDatabase): string {
  try {
    const rows = db.prepare('PRAGMA integrity_check').all();
    return rows.map((row) => String(row.integrity_check)).join('; ');
  } catch (err) {
    return `error: ${sqliteMessage(err)}`;
  }
}

function readForeignKeys(db: PlatformDatabase): string {
  try {
    const conflicts = db.prepare('PRAGMA foreign_key_check').all();
    return conflicts.length === 0 ? 'ok' : `${conflicts.length} 条冲突`;
  } catch (err) {
    return `error: ${sqliteMessage(err)}`;
  }
}

/** 与 backup.ts appliedMigrations 同一语句，但抛错上抛（verify 需要区分「读不到」与「为空」）。 */
function readMigrations(db: PlatformDatabase): MigrationRow[] {
  return db
    .prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version')
    .all()
    .map((row) => ({ version: row.version, name: row.name, checksum: row.checksum }));
}

function sameCounts(left: Record<string, number>, right: Record<string, number>): boolean {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key])
  );
}

function compareRowCounts(
  manifest: BackupManifest,
  counts: Record<string, number>,
  issues: VerifyIssue[],
): void {
  const expected = manifest.row_counts;
  if (!isPlainObject(expected)) {
    pushIssue(issues, 'VERIFY_COUNT_MISMATCH', 'manifest 缺少 row_counts 字段');
    return;
  }
  if (manifest.table_count !== Object.keys(counts).length) {
    pushIssue(
      issues,
      'VERIFY_COUNT_MISMATCH',
      `表数量与 manifest 不一致（记录 ${manifest.table_count}，实测 ${Object.keys(counts).length}）`,
    );
  }
  if (sameCounts(expected, counts)) return;
  const changed = Object.keys({ ...expected, ...counts }).filter(
    (table) => expected[table] !== counts[table],
  );
  const detail = changed
    .slice(0, 5)
    .map(
      (table) => `${table}（记录 ${expected[table] ?? '缺失'}，实测 ${counts[table] ?? '缺失'}）`,
    )
    .join('、');
  const more = changed.length > 5 ? ` 等 ${changed.length} 张表` : '';
  pushIssue(issues, 'VERIFY_COUNT_MISMATCH', `表行数与 manifest 不一致：${detail}${more}`);
}

function compareMigrations(
  manifest: BackupManifest,
  actual: MigrationRow[],
  issues: VerifyIssue[],
): void {
  const expected = manifest.schema_migrations;
  if (!Array.isArray(expected)) {
    pushIssue(issues, 'VERIFY_MIGRATION_MISMATCH', 'manifest 缺少 schema_migrations 字段');
    return;
  }
  if (expected.length !== actual.length) {
    pushIssue(
      issues,
      'VERIFY_MIGRATION_MISMATCH',
      `迁移条数与 manifest 不一致（记录 ${expected.length}，实测 ${actual.length}）`,
    );
    return;
  }
  for (let index = 0; index < expected.length; index += 1) {
    const want = expected[index];
    const got = actual[index];
    const same =
      String(want?.version) === String(got?.version) &&
      String(want?.name) === String(got?.name) &&
      String(want?.checksum) === String(got?.checksum);
    if (!same) {
      pushIssue(
        issues,
        'VERIFY_MIGRATION_MISMATCH',
        `迁移清单与 manifest 第 ${index + 1} 项（版本 ${String(got?.version ?? '?')}）不一致`,
      );
      return;
    }
  }
}

/** 五步各自独立捕获：manifest 记录的 integrity 标记、实测 integrity、外键、行数、迁移，任一步失败不掩盖其余结论。 */
function collectSnapshotReport(
  db: PlatformDatabase,
  manifest: BackupManifest,
  issues: VerifyIssue[],
): VerifySnapshotReport {
  const recorded = manifest.integrity;
  if (recorded?.integrity !== 'ok' || recorded?.foreign_keys !== 'ok') {
    pushIssue(issues, 'VERIFY_INTEGRITY_FAILED', 'manifest 记录的备份时刻 integrity/外键结论非 ok');
  }
  const integrity = readIntegrity(db);
  if (integrity !== 'ok') {
    pushIssue(
      issues,
      'VERIFY_INTEGRITY_FAILED',
      `备份快照 integrity_check 未通过（${oneLine(integrity)}）`,
    );
  }
  const foreignKeys = readForeignKeys(db);
  if (foreignKeys !== 'ok') {
    pushIssue(issues, 'VERIFY_FOREIGN_KEY_CONFLICT', `备份快照外键检查未通过（${foreignKeys}）`);
  }
  let rowCounts: Record<string, number> | null = null;
  try {
    rowCounts = tableCounts(db);
    compareRowCounts(manifest, rowCounts, issues);
  } catch (err) {
    pushIssue(issues, 'VERIFY_COUNT_UNREADABLE', `表行数无法统计（${sqliteMessage(err)}）`);
  }
  let migrations: MigrationRow[] | null = null;
  try {
    migrations = readMigrations(db);
    compareMigrations(manifest, migrations, issues);
  } catch (err) {
    pushIssue(issues, 'VERIFY_MIGRATION_UNREADABLE', `迁移清单无法读取（${sqliteMessage(err)}）`);
  }
  return { integrity, foreign_keys: foreignKeys, row_counts: rowCounts, migrations };
}

/** 以 immutable 只读连接检查快照；打开失败不中断其余校验（manifest/key/SHA256SUMS）。 */
function inspectSnapshotDb(
  dbPath: string,
  manifest: BackupManifest,
  issues: VerifyIssue[],
): VerifySnapshotReport | null {
  let db: PlatformDatabase;
  try {
    db = openImmutableSnapshot(dbPath);
  } catch (err) {
    pushIssue(
      issues,
      'VERIFY_DATABASE_OPEN',
      err instanceof PlatformError ? err.message : '备份快照无法只读打开',
    );
    return null;
  }
  try {
    db.exec('PRAGMA query_only = ON');
    return collectSnapshotReport(db, manifest, issues);
  } catch (err) {
    pushIssue(issues, 'VERIFY_DATABASE_QUERY', `备份快照无法查询（${sqliteMessage(err)}）`);
    return null;
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

/** 断言依赖快照行数；用 Object.hasOwn 判存在，原型链成员名（constructor/__proto__）不得假通过。 */
function verifyAssertions(
  assertions: VerifyAssertion[],
  snapshot: VerifySnapshotReport | null,
  issues: VerifyIssue[],
): boolean | null {
  if (assertions.length === 0) return null;
  if (!snapshot?.row_counts) {
    pushIssue(issues, 'VERIFY_ASSERT_SKIPPED', '断言未执行：快照表行数不可用');
    return false;
  }
  let ok = true;
  for (const assertion of assertions) {
    const actual = Object.hasOwn(snapshot.row_counts, assertion.table)
      ? snapshot.row_counts[assertion.table]
      : undefined;
    if (actual === undefined) {
      pushIssue(issues, 'VERIFY_ASSERT_FAILED', `断言失败：期望表 ${assertion.table} 不存在`);
      ok = false;
    } else if (assertion.kind === 'min-rows' && actual < assertion.min) {
      pushIssue(
        issues,
        'VERIFY_ASSERT_FAILED',
        `断言失败：表 ${assertion.table} 行数 ${actual} 低于下限 ${assertion.min}`,
      );
      ok = false;
    }
  }
  return ok;
}

function requiredChecksumNames(manifest: BackupManifest | null): string[] {
  if (!manifest) return [];
  const names = [
    manifest.database?.file,
    manifest.secret_key?.present ? manifest.secret_key.file : '',
    'manifest.json',
  ];
  return names.filter(isSimpleFileName);
}

/** 汇总校验结果；issues 为空即通过。bundle 只暴露 basename，调用方不得回填绝对路径。 */
export function verifyBackupBundle({ bundleDir, assertions = [] }: VerifyOptions): VerifySummary {
  const issues: VerifyIssue[] = [];
  const summary: VerifySummary = {
    bundle: sanitize(path.basename(bundleDir)),
    ok: false,
    issues,
    manifest_ok: false,
    db_ok: false,
    snapshot: null,
    key_present: null,
    key_ok: null,
    sums_ok: false,
    sums_entries: 0,
    assertions_ok: null,
  };
  const dbStart = issues.length;
  const manifestStep = readManifestStrict(bundleDir);
  if ('manifest' in manifestStep) {
    const { manifest } = manifestStep;
    summary.manifest_ok = true;
    const dbPath = verifyDatabaseFile(bundleDir, manifest.database, issues);
    summary.db_ok = dbPath !== null && issues.length === dbStart;
    if (dbPath) summary.snapshot = inspectSnapshotDb(dbPath, manifest, issues);
    const key = verifySecretKey(bundleDir, manifest.secret_key, issues);
    summary.key_present = key.present;
    summary.key_ok = key.ok;
  } else {
    issues.push(manifestStep.fatal);
  }
  const manifest = 'manifest' in manifestStep ? manifestStep.manifest : null;
  const sums = verifyChecksumsFile(bundleDir, requiredChecksumNames(manifest), issues);
  summary.sums_ok = sums.ok;
  summary.sums_entries = sums.entries;
  summary.assertions_ok = verifyAssertions(assertions, summary.snapshot, issues);
  summary.ok = issues.length === 0;
  return summary;
}
