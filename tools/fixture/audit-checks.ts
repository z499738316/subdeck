// C1 审计的结构/证据检查：表、行数、FK、未声明列、manifest、权限、gitignore、临时目录。
import fs from 'node:fs';
import path from 'node:path';
import type { Database } from 'node:sqlite';
import {
  MASKING_RULES_VERSION,
  SCAN_PATTERNS_VERSION,
  SENSITIVE_COLUMN_ACTIONS,
  TABLE_NAMES,
  TOOL_MARKER,
  TOOL_NAME,
  TOOL_VERSION,
} from './constants.ts';
import { clearValueForColumn, expectedColumnSet } from './column-policy.ts';
import type { FileDigestInfo, FixtureManifest } from './manifest.ts';
import { fileDigest } from './manifest.ts';
import { scanCiphertexts } from './scan.ts';

export interface AuditDeps {
  gitIgnored?: () => number | null;
  gitStatusShort?: () => string | null;
  listToolTmpDirs?: () => string[];
  [key: string]: unknown;
}

export type ResolvedAuditDeps = AuditDeps & {
  gitIgnored: () => number | null;
  gitStatusShort: () => string | null;
  listToolTmpDirs: () => string[];
};

interface ManifestCheck {
  ok: boolean;
  fields: Record<string, unknown>;
  present?: boolean;
  binding_error?: string | null;
  tool_version?: string;
  masking_rules_version?: string;
  patterns_version?: string;
  scan_hits?: number;
  equality_hits?: number;
}

function modeOf(filePath: string): string | null {
  try {
    return (fs.statSync(filePath).mode & 0o777).toString(8);
  } catch {
    return null;
  }
}

export function checkTables(db: Database): {
  ok: boolean;
  table_count: number;
  missing: string[];
  extra: string[];
} {
  const names: string[] = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name));
  const expected = TABLE_NAMES.slice().sort();
  const missing = expected.filter((table) => !names.includes(table));
  const extra = names.filter((table) => !expected.includes(table));
  return {
    ok: missing.length === 0 && extra.length === 0,
    table_count: names.length,
    missing,
    extra,
  };
}

export function checkRowCounts(
  db: Database,
  manifest: FixtureManifest | null,
): { ok: boolean; row_counts: Record<string, number>; mismatched: string[] } {
  const actual: Record<string, number> = {};
  const tableNames = new Set(
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map((row) => String(row.name)),
  );
  for (const table of TABLE_NAMES) {
    // 缺表不计为读取错误：结构检查已报 missing，行数按缺失（-1）参与比对，
    // 让旧 schema 夹具得到干净的违规报告而不是库错误。
    if (!tableNames.has(table)) {
      actual[table] = -1;
      continue;
    }
    const row = db.prepare(`SELECT COUNT(*) AS n FROM "${table.replace(/"/g, '""')}"`).get();
    if (!row) throw new Error(`无法读取表 ${table} 的行数`);
    actual[table] = Number(row.n);
  }
  const recorded = manifest?.output?.db?.row_counts || null;
  const mismatched = recorded
    ? TABLE_NAMES.filter((table) => Number(recorded[table] ?? -1) !== actual[table])
    : [];
  return { ok: Boolean(recorded) && mismatched.length === 0, row_counts: actual, mismatched };
}

export function checkIntegrity(db: Database): {
  ok: boolean;
  integrity_check: string;
  foreign_key_check: number;
} {
  const integrity = String(
    Object.values(db.prepare('PRAGMA integrity_check').get() || {})[0] ?? '',
  );
  const foreignKeys = db.prepare('PRAGMA foreign_key_check').all().length;
  return {
    ok: integrity === 'ok' && foreignKeys === 0,
    integrity_check: integrity,
    foreign_key_check: foreignKeys,
  };
}

function undeclaredInfo(db: Database, table: string): Array<Record<string, unknown>> {
  const expected = expectedColumnSet(table);
  return db
    .prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`)
    .all()
    .filter((info) => !expected.has(String(info.name)));
}

export function checkUndeclared(db: Database): {
  ok: boolean;
  undeclared_columns: number;
  undeclared_dirty: number;
  tables: Array<{ table: string; column: string }>;
} {
  let columns = 0;
  let dirty = 0;
  const tables: Array<{ table: string; column: string }> = [];
  for (const table of TABLE_NAMES) {
    for (const info of undeclaredInfo(db, table)) {
      columns += 1;
      tables.push({ table, column: String(info.name) });
      const expectedValue = clearValueForColumn(info);
      const statement = db.prepare(
        `SELECT "${String(info.name).replace(/"/g, '""')}" AS value FROM "${table.replace(/"/g, '""')}"`,
      );
      for (const row of statement.iterate()) {
        const value = row.value;
        const cleared = Buffer.isBuffer(expectedValue)
          ? Buffer.isBuffer(value) && value.length === 0
          : value === expectedValue;
        if (!cleared) dirty += 1;
      }
    }
  }
  return { ok: dirty === 0, undeclared_columns: columns, undeclared_dirty: dirty, tables };
}

// 不依赖列名：未声明/历史列里的 v1 密文也必须可解且明文为哨兵。
export function checkCiphertexts(
  db: Database,
  key: Buffer,
): { ok: boolean; v1_undecryptable_with_fixture_key: number; v1_decrypted_non_sentinel: number } {
  const scan = {
    v1_undecryptable_with_fixture_key: 0,
    v1_decrypted_non_sentinel: 0,
  };
  scanCiphertexts(db, key, scan);
  return {
    ok: scan.v1_undecryptable_with_fixture_key === 0 && scan.v1_decrypted_non_sentinel === 0,
    ...scan,
  };
}

export function checkManifestFields(
  manifest: FixtureManifest | null,
  dbPath: string,
): ManifestCheck & { fields: Record<string, unknown> } {
  const tool: Partial<FixtureManifest['tool']> = manifest?.tool || {};
  const masking: Partial<FixtureManifest['masking']> = manifest?.masking || {};
  const scan: Partial<FixtureManifest['scan']> = manifest?.scan || {};
  const output: Partial<FixtureManifest['output']['db']> = manifest?.output?.db || {};
  const fields = {
    tool_name: tool.name === TOOL_NAME,
    tool_marker: tool.marker === TOOL_MARKER,
    tool_version: tool.version === TOOL_VERSION,
    masking_rules_version: tool.masking_rules_version === MASKING_RULES_VERSION,
    patterns_version: scan.patterns_version === SCAN_PATTERNS_VERSION,
    generated_at: isValidIsoDate(manifest?.generated_at),
    scan_hits: Number(scan.hits) === 0,
    masking_equality_hits: Number(masking.sensitive_equality_hits) === 0,
    scan_equality_hits: Number(scan.sensitive_equality_hits) === 0,
    db_file: output.file === path.basename(dbPath),
    db_integrity: output.integrity_check === 'ok',
    db_foreign_keys: Number(output.foreign_key_check) === 0,
  };
  return {
    ok: Object.values(fields).every(Boolean),
    fields,
    tool_version: String(tool.version || ''),
    masking_rules_version: String(tool.masking_rules_version || ''),
    patterns_version: String(scan.patterns_version || ''),
    scan_hits: Number(scan.hits) || 0,
    equality_hits: Number(masking.sensitive_equality_hits) || 0,
  };
}

function isValidIsoDate(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Date.parse(value));
}

function isRegularFile(filePath: string): boolean {
  try {
    const stat = fs.lstatSync(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function sameRealDir(a: string, b: string): boolean {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}

function basenameOf(value: unknown): string {
  return typeof value === 'string' ? path.basename(value) : '';
}

export interface ManifestBindingInput {
  manifest: FixtureManifest | null;
  dbPath: string;
  manifestPath: string;
  outDir: string;
  allowManifestOutside?: boolean;
}

/**
 * P3/P4：把 manifest 与实际 DB/key 绑定，并校验路径布局。
 * 返回 { ok, fields, key, reason }；key 只有在全部 key 字段通过时才返回 Buffer。
 * 不输出 key 内容，只输出长度/布尔/错误类别。
 */
export interface ManifestBindingResult {
  ok: boolean;
  fields: Record<string, unknown>;
  key: Buffer | null;
  reason: string | null;
}
export function checkManifestBinding(input: ManifestBindingInput): ManifestBindingResult {
  const { manifest, dbPath, manifestPath, outDir, allowManifestOutside = false } = input;
  if (!manifest) {
    return { ok: false, fields: { present: false }, key: null, reason: 'manifest_missing' };
  }
  const output: Partial<FixtureManifest['output']> = manifest.output || {};
  const outputDb: Partial<FixtureManifest['output']['db']> = output.db || {};
  const secretKey: Partial<FixtureManifest['output']['secret_key']> = output.secret_key || {};
  const source: Partial<FixtureManifest['source']> = manifest.source || {};
  const keyFile = typeof secretKey.file === 'string' ? secretKey.file : '';
  const keyPath = keyFile ? path.join(outDir, path.basename(keyFile)) : '';
  const dbDigest = safeDigest(dbPath);
  const keyDigest = keyPath ? safeDigest(keyPath) : null;
  const fields = {
    present: true,
    db_regular_file: isRegularFile(dbPath),
    db_sha256: Boolean(dbDigest && dbDigest.sha256 === outputDb.sha256),
    db_bytes: Boolean(dbDigest && dbDigest.bytes === Number(outputDb.bytes)),
    manifest_regular_file: isRegularFile(manifestPath),
    manifest_in_db_dir: allowManifestOutside
      ? true
      : sameRealDir(path.dirname(dbPath), path.dirname(manifestPath)),
    manifest_distinct: !samePath(manifestPath, dbPath),
    source_not_output:
      basenameOf(source.file) !== basenameOf(outputDb.file) &&
      basenameOf(source.file) !== basenameOf(keyFile),
    secret_key_declared:
      Boolean(keyFile) &&
      path.basename(keyFile) === keyFile &&
      /^[0-9a-f]{64}$/i.test(String(secretKey.sha256 || '')) &&
      Number(secretKey.bytes) > 0,
    secret_key_regular_file: isRegularFile(keyPath),
    secret_key_sha256: Boolean(keyDigest && keyDigest.sha256 === secretKey.sha256),
    secret_key_bytes: Boolean(
      keyDigest && keyDigest.bytes === 32 && Number(secretKey.bytes) === 32,
    ),
    secret_key_mode: keyPath ? modeOf(keyPath) === '600' : false,
    secret_key_distinct:
      basenameOf(keyFile) !== basenameOf(outputDb.file) &&
      basenameOf(keyFile) !== path.basename(manifestPath),
  };
  const failed = Object.entries(fields).find(([, ok]) => !ok);
  let key: Buffer | null = null;
  let reason: string | null = failed ? failed[0] : null;
  if (!failed) {
    try {
      key = fs.readFileSync(keyPath);
    } catch {
      key = null;
      reason = 'secret_key_unreadable';
    }
  }
  return { ok: !failed && Boolean(key), fields, key, reason };
}

function samePath(a: string, b: string): boolean {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
}

function safeDigest(filePath: string): FileDigestInfo | null {
  try {
    return fileDigest(filePath);
  } catch {
    return null;
  }
}

export interface PermissionInput {
  dbPath: string;
  manifestPath: string;
  outDir: string;
  manifest: FixtureManifest | null;
}

export function checkPermissions({ dbPath, manifestPath, outDir, manifest }: PermissionInput): {
  ok: boolean;
  dir_mode: string | null;
  files: { db: string | null; manifest: string | null; secret_key?: string | null };
} {
  const keyFile = manifest?.output?.secret_key?.file;
  const files: { db: string | null; manifest: string | null; secret_key?: string | null } = {
    db: modeOf(dbPath),
    manifest: modeOf(manifestPath),
  };
  if (keyFile) files.secret_key = modeOf(path.join(outDir, path.basename(String(keyFile))));
  const dir = modeOf(outDir);
  return {
    ok:
      dir === '700' && files.db === '600' && files.manifest === '600' && files.secret_key === '600',
    dir_mode: dir,
    files,
  };
}

export function checkGit(deps: ResolvedAuditDeps): {
  ok: boolean;
  ignored: boolean;
  status_clean: boolean;
  error?: string;
} {
  const ignored = deps.gitIgnored();
  const status = deps.gitStatusShort();
  return {
    ok: ignored === 0 && status === '',
    ignored: ignored === 0,
    status_clean: status === '',
    error: ignored === null || status === null ? 'git_unavailable' : undefined,
  };
}

function readSiblingDirs(parent: string, base: string): string[] {
  try {
    return fs
      .readdirSync(parent)
      .filter((name) => name.startsWith(`${base}.tmp-`) || name.startsWith(`${base}.old-`));
  } catch {
    return [];
  }
}

export function checkTmpDirs(
  deps: ResolvedAuditDeps,
  outDir: string,
): { ok: boolean; tools: number; siblings: number } {
  const dirs = deps.listToolTmpDirs();
  const siblings = readSiblingDirs(path.dirname(outDir), path.basename(outDir));
  return {
    ok: dirs.length === 0 && siblings.length === 0,
    tools: dirs.length,
    siblings: siblings.length,
  };
}

export function sensitiveColumnActions(table: string): Array<[string, string]> {
  const actions = SENSITIVE_COLUMN_ACTIONS[table] || {};
  return Object.entries(actions).filter(([, action]) => ['S', 'M', 'A'].includes(action));
}
