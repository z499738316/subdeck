#!/usr/bin/env node
// 生产快照 → 脱敏测试夹具：CLI 入口；核心逻辑可被单测直接调用。
import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import {
  MASKING_RULES_VERSION,
  SCAN_PATTERNS_VERSION,
  TABLE_NAMES,
  TOOL_MARKER,
  TOOL_NAME,
} from './fixture/constants.ts';
import { assertMatrixCoverage, assertSourceSchema } from './fixture/column-policy.ts';
import { generateFixtureKey } from './fixture/crypto.ts';
import type { FixtureManifest } from './fixture/manifest.ts';
import { buildManifest, fileDigest, writeManifest } from './fixture/manifest.ts';
import { maskDatabase } from './fixture/masker.ts';
import {
  PathSafetyError,
  assertManifestPlacement,
  assertSourceOutsideOut,
  resolveSafePath,
} from './fixture/path-safety.ts';
import { tableColumns } from './fixture/scan.ts';
import {
  MARKER_NAME,
  cleanupStaleTmpDirs,
  createToolTmpDir,
  randomSuffix,
  removeToolTmpDir,
} from './fixture/tmp-dirs.ts';
import {
  collectRowCounts,
  countBusinessTables,
  scanManifestText,
  verifyFixture,
} from './fixture/verify.ts';

const EXIT_OK = 0;
const EXIT_USAGE = 1;
const EXIT_OUTPUT_EXISTS = 2;
const EXIT_VERIFY = 3;
const ALLOWED_OUT_ENTRIES = new Set(['subdeck.db', 'secret.key', 'manifest.json']);

type MaskDatabaseResult = ReturnType<typeof maskDatabase>;

export interface FixtureScanReport extends Record<string, number> {
  hits: number;
}

export interface FixtureVerifyProfile {
  timings_ms: Record<string, number>;
  stats: { rows: number; text_cells: number; [key: string]: unknown };
  token_counts?: Record<string, number> | undefined;
  [key: string]: unknown;
}

export interface FixtureVerifyReport {
  ok: boolean;
  errors: string[];
  row_counts: Record<string, number>;
  source_row_counts: Record<string, number>;
  table_count?: number;
  integrity_check: string;
  foreign_key_check: number;
  scan: FixtureScanReport;
  undeclared_columns: number;
  undeclared_dirty_values: number;
  sensitive_equality_hits: number;
  sensitive_equality_columns?: unknown;
  profile?: FixtureVerifyProfile;
}

export interface GeneratedFixture {
  out: string;
  manifest: FixtureManifest;
  report: FixtureVerifyReport;
  manifestPath: string;
}

export interface GenerateFixtureOptions {
  source?: string;
  out?: string;
  manifestPath?: string;
  force?: boolean;
  quiet?: boolean;
  logger?: (line: string) => void;
}

export interface ParsedFixtureArgs {
  force: boolean;
  quiet: boolean;
  help?: boolean;
  source?: string;
  out?: string;
  manifestPath?: string;
  [key: string]: unknown;
}

interface FixtureBuildContext {
  sourcePath: string;
  out: string;
  manifestPath: string;
  relative: string;
  quiet: boolean;
  profile: boolean;
  logger: (line: string) => void;
  sourceShaBefore: string;
  sourceDb: Database;
  staging: string | null;
  force: boolean;
}

export class FixtureError extends Error {
  exitCode: number;

  constructor(message: string, exitCode = EXIT_USAGE) {
    super(message);
    this.name = 'FixtureError';
    this.exitCode = exitCode;
  }
}

function safePath(
  raw: string | undefined,
  options: { label: string; mustExist?: boolean },
): string {
  try {
    return resolveSafePath(raw, options);
  } catch (err) {
    if (err instanceof PathSafetyError) throw new FixtureError(err.message, EXIT_USAGE);
    throw err;
  }
}

function integrityValue(db: Database): string {
  const row = db.prepare('PRAGMA integrity_check').get();
  return String(Object.values(row || {})[0] ?? '');
}

function rejectLiveJournal(sourcePath: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = `${sourcePath}${suffix}`;
    if (!fs.existsSync(sidecar)) continue;
    if (fs.statSync(sidecar).size > 0) {
      throw new FixtureError('源库存在非空 WAL/SHM/journal，请先用 VACUUM INTO 生成一致快照');
    }
  }
}

function isToolManifestFile(file: string): boolean {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (
      parsed?.tool?.name === TOOL_NAME &&
      parsed?.tool?.marker === TOOL_MARKER &&
      parsed?.tool?.masking_rules_version === MASKING_RULES_VERSION
    );
  } catch {
    return false;
  }
}

/**
 * --force 只允许覆盖本工具生成的目录：
 * manifest 的 name/marker/rules 版本匹配，且目录里没有用户混合文件。
 */
function assertForceable(out: string): void {
  const entries = fs.readdirSync(out);
  const extras = entries.filter((name) => !ALLOWED_OUT_ENTRIES.has(name));
  for (const name of extras) {
    const target = path.join(out, name);
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || !isToolManifestFile(target)) {
      throw new FixtureError('输出目录含非本工具文件，拒绝覆盖', EXIT_OUTPUT_EXISTS);
    }
  }
  const manifestPath = path.join(out, 'manifest.json');
  if (!fs.existsSync(manifestPath) || !isToolManifestFile(manifestPath)) {
    throw new FixtureError('输出目录 manifest 非法，拒绝覆盖', EXIT_OUTPUT_EXISTS);
  }
  for (const required of ['subdeck.db', 'secret.key']) {
    const target = path.join(out, required);
    if (!fs.existsSync(target) || !fs.lstatSync(target).isFile()) {
      throw new FixtureError('输出目录缺少本工具文件，拒绝覆盖', EXIT_OUTPUT_EXISTS);
    }
  }
}

function moveDirectory(source: string, target: string): void {
  try {
    fs.renameSync(source, target);
    return;
  } catch (err) {
    const code = typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
    if (code !== 'EXDEV') throw err;
  }
  fs.cpSync(source, target, { recursive: true });
  fs.rmSync(source, { recursive: true, force: true });
}

function copyStagingFiles(staging: string, target: string): void {
  fs.mkdirSync(target, { mode: 0o700 });
  for (const entry of fs.readdirSync(staging)) {
    if (entry === MARKER_NAME) continue;
    const source = path.join(staging, entry);
    const destination = path.join(target, entry);
    fs.cpSync(source, destination, { recursive: true });
  }
}

/** 原子发布：暂存/备份都在仓库外，仓库内只出现脱敏后的 publish 目录。 */
function publishStaging(staging: string, out: string, force: boolean): void {
  if (fs.existsSync(out)) {
    if (!force) throw new FixtureError('输出目录已存在', EXIT_OUTPUT_EXISTS);
    assertForceable(out);
  }
  const publish = `${out}.tmp-${process.pid}-${randomSuffix()}`;
  let backupRoot: string | null = null;
  let backupDir: string | null = null;
  try {
    copyStagingFiles(staging, publish);
    if (fs.existsSync(out)) {
      backupRoot = createToolTmpDir('backup');
      backupDir = path.join(backupRoot, 'fixture');
      moveDirectory(out, backupDir);
      fs.chmodSync(backupDir, 0o700);
    }
    fs.renameSync(publish, out);
    if (backupRoot) removeToolTmpDir(backupRoot);
    return;
  } catch (err) {
    if (fs.existsSync(publish)) fs.rmSync(publish, { recursive: true, force: true });
    if (backupDir && fs.existsSync(backupDir)) {
      fs.rmSync(out, { recursive: true, force: true });
      moveDirectory(backupDir, out);
    }
    if (backupRoot) removeToolTmpDir(backupRoot);
    throw err;
  }
}

function cleanupDatabaseSidecars(dir: string): void {
  for (const name of fs.readdirSync(dir)) {
    if (/\.db-(wal|shm|journal)$/.test(name)) fs.rmSync(path.join(dir, name), { force: true });
  }
}

function openSource(sourcePath: string): Database {
  const db = new Database(sourcePath, { readOnly: true });
  db.exec('PRAGMA query_only=ON');
  return db;
}

function precheckSource(db: Database): Record<string, number> {
  assertMatrixCoverage();
  if (integrityValue(db) !== 'ok') throw new FixtureError('源库 integrity_check 非 ok');
  const tables = countBusinessTables(db);
  if (tables.count !== TABLE_NAMES.length || tables.names.join(',') !== tables.expected.join(',')) {
    throw new FixtureError('源库业务表数量或表名与当前 schema 不一致');
  }
  assertSourceSchema(db, tableColumns);
  return collectRowCounts(db);
}

function buildAndVerify({
  sourcePath,
  staging,
  sourceDb,
  outputDb,
  sourceRowCounts,
  sourceShaBefore,
  logger,
  quiet,
  profile,
}: {
  sourcePath: string;
  staging: string;
  sourceDb: Database;
  outputDb: Database;
  sourceRowCounts: Record<string, number>;
  sourceShaBefore: string;
  logger: (line: string) => void;
  quiet: boolean;
  profile: boolean;
}): { key: Buffer; keyPath: string; masking: MaskDatabaseResult; report: FixtureVerifyReport } {
  outputDb.exec('PRAGMA journal_mode=DELETE');
  try {
    outputDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    /* 非 WAL 模式无需 checkpoint */
  }
  const key = generateFixtureKey();
  const keyPath = path.join(staging, 'secret.key');
  fs.writeFileSync(keyPath, key, { mode: 0o600 });
  const masking = maskDatabase({ db: outputDb, key });
  // VACUUM 重建文件，避免 free page 里残留源库原始页。
  outputDb.exec('VACUUM');
  const sourceShaAfter = fileDigest(sourcePath).sha256;
  const report: FixtureVerifyReport = verifyFixture({
    sourceDb,
    outputDb,
    key,
    sourceShaBefore,
    sourceShaAfter,
    profile,
    onProgress: quiet
      ? null
      : ({ rows }: { rows: number }) => logger(`verify progress: rows=${rows}`),
  });
  if (!report.ok) {
    throw new FixtureError(`生成后校验失败：${report.errors.join('; ')}`, EXIT_VERIFY);
  }
  if (report.row_counts && JSON.stringify(report.row_counts) !== JSON.stringify(sourceRowCounts)) {
    throw new FixtureError('逐表行数与源快照不一致', EXIT_VERIFY);
  }
  if (profile && !quiet) logger(`verify profile: ${JSON.stringify(report.profile)}`);
  return { key, keyPath, masking, report };
}

function selectManifestPath(
  options: GenerateFixtureOptions,
  out: string,
  sourcePath: string,
): { manifestPath: string; relative: string } {
  const defaultPath = path.join(out, 'manifest.json');
  if (!options.manifestPath) return { manifestPath: defaultPath, relative: 'manifest.json' };
  const manifestPath = safePath(options.manifestPath, { label: 'manifest 路径' });
  try {
    assertManifestPlacement({ manifestPath, out, sourcePath });
  } catch (err) {
    if (err instanceof PathSafetyError) throw new FixtureError(err.message, EXIT_USAGE);
    throw err;
  }
  const relative = path.relative(out, manifestPath);
  if (!relative || path.isAbsolute(relative) || path.dirname(relative) !== '.') {
    throw new FixtureError('manifest 必须是输出目录内的直接文件');
  }
  return { manifestPath, relative };
}

function writeFixtureManifest({
  staging,
  sourcePath,
  out,
  masking,
  report,
  relative,
}: {
  staging: string;
  sourcePath: string;
  out: string;
  masking: MaskDatabaseResult;
  report: FixtureVerifyReport;
  relative: string;
}): FixtureManifest {
  const dbPath = path.join(staging, 'subdeck.db');
  const keyPath = path.join(staging, 'secret.key');
  const sourceDigest = fileDigest(sourcePath);
  const manifest = buildManifest({
    generatedAt: new Date().toISOString(),
    source: {
      file: sourceDigest.file,
      bytes: sourceDigest.bytes,
      sha256: sourceDigest.sha256,
    },
    outputDb: fileDigest(dbPath),
    secretKey: fileDigest(keyPath),
    sourceRowCounts: report.source_row_counts,
    outputRowCounts: report.row_counts,
    sourceIntegrity: 'ok',
    outputIntegrity: report.integrity_check,
    foreignKeyCheck: report.foreign_key_check,
    masking,
    scan: report.scan,
    sensitiveEqualityHits: report.sensitive_equality_hits,
    patternsVersion: SCAN_PATTERNS_VERSION,
    notes: [
      'DB SHA256 可能因 GCM 随机 IV 与运行时间不同而变化；解密后的哨兵与行数统计保持一致。',
      `masking_rules_version=${MASKING_RULES_VERSION}`,
      `out=${path.basename(out)}`,
      `undeclared_columns=${report.undeclared_columns}`,
    ],
  });
  const defaultText = writeManifest(path.join(staging, 'manifest.json'), manifest);
  if (relative !== 'manifest.json') {
    const target = path.join(staging, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target, defaultText, { mode: 0o600 });
  }
  const manifestScan = scanManifestText(defaultText);
  if (manifestScan.hits !== 0) {
    throw new FixtureError('manifest 敏感扫描命中非 0', EXIT_VERIFY);
  }
  return manifest;
}

function logTable(
  logger: (line: string) => void,
  table: string,
  rows: number,
  quiet: boolean,
): void {
  if (!quiet) logger(`table ${table}: ${rows}`);
}

export function generateFixture(options: GenerateFixtureOptions): GeneratedFixture {
  const sourcePath = safePath(options.source, { label: '源库', mustExist: true });
  if (!fs.statSync(sourcePath).isFile()) throw new FixtureError('源库不是文件');
  const out = safePath(options.out, { label: '输出目录' });
  try {
    assertSourceOutsideOut({ sourcePath, out });
  } catch (err) {
    if (err instanceof PathSafetyError) throw new FixtureError(err.message, EXIT_USAGE);
    throw err;
  }
  const { manifestPath, relative } = selectManifestPath(options, out, sourcePath);
  rejectLiveJournal(sourcePath);
  cleanupStaleTmpDirs();
  if (fs.existsSync(out)) {
    if (!options.force) throw new FixtureError('输出目录已存在', EXIT_OUTPUT_EXISTS);
    assertForceable(out);
  }
  return generateFixtureStaging(options, { sourcePath, out, manifestPath, relative });
}

function generateFixtureStaging(
  options: GenerateFixtureOptions,
  {
    sourcePath,
    out,
    manifestPath,
    relative,
  }: {
    sourcePath: string;
    out: string;
    manifestPath: string;
    relative: string;
  },
): GeneratedFixture {
  const ctx: FixtureBuildContext = {
    sourcePath,
    out,
    manifestPath,
    relative,
    quiet: Boolean(options.quiet),
    profile: process.env.FIXTURE_PROFILE === '1',
    logger: options.logger || ((line: string) => process.stdout.write(`${line}\n`)),
    sourceShaBefore: fileDigest(sourcePath).sha256,
    sourceDb: openSource(sourcePath),
    staging: null,
    force: Boolean(options.force),
  };
  try {
    return runFixtureBuild(ctx);
  } finally {
    ctx.sourceDb.close();
    if (ctx.staging) removeToolTmpDir(ctx.staging);
  }
}

function runFixtureBuild(ctx: FixtureBuildContext): GeneratedFixture {
  const { sourcePath, sourceDb, sourceShaBefore, logger, quiet, profile } = ctx;
  let sourceRowCounts: Record<string, number>;
  try {
    sourceRowCounts = precheckSource(sourceDb);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw err instanceof FixtureError ? err : new FixtureError(message, EXIT_USAGE);
  }
  const staging = createToolTmpDir('staging');
  ctx.staging = staging;
  const dbPath = path.join(staging, 'subdeck.db');
  fs.copyFileSync(sourcePath, dbPath);
  fs.chmodSync(dbPath, 0o600);
  const outputDb = new Database(dbPath);
  try {
    const { masking, report } = buildAndVerify({
      sourcePath,
      staging,
      sourceDb,
      outputDb,
      sourceRowCounts,
      sourceShaBefore,
      logger,
      quiet,
      profile,
    });
    for (const table of TABLE_NAMES) logTable(logger, table, report.row_counts[table], quiet);
    outputDb.exec('PRAGMA journal_mode=DELETE');
    outputDb.close();
    cleanupDatabaseSidecars(staging);
    const manifest = writeFixtureManifest({
      staging,
      sourcePath,
      out: ctx.out,
      masking,
      report,
      relative: ctx.relative,
    });
    publishStaging(staging, ctx.out, ctx.force);
    logger(
      quiet
        ? `fixture generated: tables=${TABLE_NAMES.length} scan_hits=${report.scan.hits} equality_hits=${report.sensitive_equality_hits}`
        : `fixture generated: out=${path.basename(ctx.out)} tables=${TABLE_NAMES.length} scan_hits=${report.scan.hits} equality_hits=${report.sensitive_equality_hits}`,
    );
    return { out: ctx.out, manifest, report, manifestPath: ctx.manifestPath };
  } finally {
    try {
      outputDb.close();
    } catch {
      /* 已关闭 */
    }
  }
}

export function parseArgs(argv: string[]): ParsedFixtureArgs {
  const options: ParsedFixtureArgs = { force: false, quiet: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--force') options.force = true;
    else if (arg === '--quiet') options.quiet = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (['--source', '--out', '--manifest'].includes(arg)) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new FixtureError(`参数 ${arg} 缺少值`);
      const key = arg === '--manifest' ? 'manifestPath' : arg.slice(2);
      options[key] = value;
      index += 1;
    } else {
      throw new FixtureError(`未知参数：${arg}`);
    }
  }
  return options;
}

function usage(): string {
  return 'usage: node tools/fixture-snapshot.ts --source <db> --out <dir> [--manifest <out/manifest.json>] [--force] [--quiet]';
}

function main(argv: string[]): number {
  let options: ParsedFixtureArgs;
  try {
    options = parseArgs(argv);
    if (options.help) {
      process.stdout.write(`${usage()}\n`);
      return EXIT_OK;
    }
    if (!options.source || !options.out) throw new FixtureError(usage());
    generateFixture(options);
    return EXIT_OK;
  } catch (err) {
    const code = err instanceof FixtureError ? err.exitCode : EXIT_USAGE;
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`fixture-snapshot: ${message}\n`);
    return code;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
