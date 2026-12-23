/*
 * 平台数据库文件校验与打开（B2-AC-02/05）。
 *
 * - 只接受绝对路径；父目录必须真实存在且是目录（realpath 解析）。
 * - 目标已存在时必须是普通文件，拒绝符号链接；新建/既有目标 chmod 0600。
 * - dataDir 策略（B2 返工 M2）：字面路径与 realpath 都不得是文件系统根、/data
 *   或仓库 data；dataDir 自身不允许是符号链接，父级符号链接按 realpath 复检。
 * - busy_timeout 只在显式打开时设置，默认 5000ms。
 * - W1-1：非只读写连接统一 journal_mode=WAL + synchronous=FULL（读回校验，
 *   失败 fail-fast，不静默降级；并发首启切换冲突在 busy_timeout 预算内有界重试）；
 *   SUB_DECK_SQLITE_JOURNAL_MODE=delete 可回退 DELETE+FULL；只读连接不改模式、
 *   不创建 sidecar。
 * - 错误信息不含绝对路径，便于 CLI 输出脱敏。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Database } from 'node:sqlite';
import type { PlatformDatabase } from '../types/db.js';
import { PlatformError } from './errors.js';

export const DEFAULT_BUSY_TIMEOUT_MS = 5000;
export const SQLITE_JOURNAL_MODE = 'wal';
export const SQLITE_SYNCHRONOUS_FULL = 2;
export const SQLITE_JOURNAL_MODE_ENV = 'SUB_DECK_SQLITE_JOURNAL_MODE';
export type SqliteJournalMode = 'wal' | 'delete';
const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const;

const PLATFORM_DIR = path.dirname(fileURLToPath(import.meta.url));
// 源码布局 <repo>/src/platform 与构建布局 <repo>/dist/src/platform 都要解析到真实仓库根：
// 否则 dist 下 REPO_DATA_DIR 会漂移成 <repo>/dist/data，仓库 data 守卫失去保护。
const IS_DIST_LAYOUT = path.basename(path.dirname(path.dirname(PLATFORM_DIR))) === 'dist';
export const REPO_ROOT = path.resolve(PLATFORM_DIR, IS_DIST_LAYOUT ? '../../..' : '../..');
export const REPO_DATA_DIR = path.join(REPO_ROOT, 'data');
// 构建产物目录下的 data 同样不得作为 DATA_DIR：dist 布局的默认入口会算到 <repo>/dist/data，
// 必须与源码布局一样 fail-fast，避免把运行数据写进构建产物。
export const DIST_DATA_DIR = path.join(REPO_ROOT, 'dist', 'data');
/*
 * B6a 裁决 2：运行时 initDb 允许容器标准 DATA_DIR=/data（显式 opt-in）；
 * 迁移/备份/恢复 CLI 仍默认禁止 /data，除非显式 --allow-data-root。
 * 系统目录始终禁止，避免把数据库写进 /etc、/usr 等位置。
 */
export const FORBIDDEN_DATA_DIR_PREFIXES = Object.freeze([
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/boot',
  '/proc',
  '/sys',
  '/dev',
  '/lib',
  '/lib64',
]);
export const CONTAINER_DATA_ROOT = '/data';

export function assertAbsolutePath(value: unknown, label: string): void {
  if (typeof value !== 'string' || value.length === 0 || !path.isAbsolute(value)) {
    throw new PlatformError('INVALID_ARGUMENTS', `${label} 必须是绝对路径`);
  }
}

export function validateBusyTimeout(value: number | undefined): number {
  if (value === undefined) return DEFAULT_BUSY_TIMEOUT_MS;
  if (!Number.isInteger(value) || value < 0) {
    throw new PlatformError('INVALID_ARGUMENTS', 'busyTimeoutMs 必须是非负整数');
  }
  return value;
}

/**
 * 解析 realpath；路径尾部不存在时逐级向上解析，再拼回缺失段。
 * 参数与返回值都是绝对路径；错误码稳定，不回显路径。
 */
function realpathAllowMissing(target: string, label: string): string {
  let current = target;
  const missing: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...missing.reverse());
    } catch (err) {
      const error = err as { code?: unknown } | null | undefined;
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
        throw new PlatformError('DATA_DIR_INVALID', `${label} 路径不可访问`);
      }
      const parent = path.dirname(current);
      if (parent === current) {
        throw new PlatformError('DATA_DIR_INVALID', `${label} 路径无法解析`);
      }
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function isSameOrInside(candidate: string, base: string): boolean {
  const normalized = path.resolve(base);
  return candidate === normalized || candidate.startsWith(`${normalized}${path.sep}`);
}

/** realpath；路径不存在时返回字面路径（仅在比较历史/构建目录时使用）。 */
function realExistingPath(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return target;
  }
}

function assertNotForbiddenDataDir(
  candidate: string,
  label: string,
  { allowDataRoot = false }: { allowDataRoot?: boolean } = {},
): void {
  if (candidate === path.parse(candidate).root) {
    throw new PlatformError('DATA_DIR_INVALID', `${label} 不能是文件系统根目录`);
  }
  for (const prefix of FORBIDDEN_DATA_DIR_PREFIXES) {
    if (isSameOrInside(candidate, prefix)) {
      throw new PlatformError('DATA_DIR_FORBIDDEN', `${label} 不能指向系统目录`);
    }
  }
  if (!allowDataRoot && isSameOrInside(candidate, CONTAINER_DATA_ROOT)) {
    throw new PlatformError(
      'DATA_DIR_FORBIDDEN',
      `${label} 不能指向 /data（需显式允许容器数据根）`,
    );
  }
  if (
    isSameOrInside(candidate, REPO_DATA_DIR) ||
    isSameOrInside(candidate, realExistingPath(REPO_DATA_DIR)) ||
    isSameOrInside(candidate, DIST_DATA_DIR) ||
    isSameOrInside(candidate, realExistingPath(DIST_DATA_DIR))
  ) {
    throw new PlatformError('DATA_DIR_FORBIDDEN', `${label} 不能指向仓库 data`);
  }
}

/**
 * 校验 dataDir 的字面路径与 realpath 均落在允许范围；不创建目录、不写文件系统。
 * 返回 { literal, real, existed }，调用方负责建目录并再次 realpath。
 */
export function assertAllowedDataDirPath(
  dataDir: string,
  { label = 'dataDir', allowDataRoot = false }: { label?: string; allowDataRoot?: boolean } = {},
): { literal: string; real: string; existed: boolean } {
  assertAbsolutePath(dataDir, label);
  const literal = path.resolve(dataDir);
  let stat: fs.Stats | null = null;
  try {
    stat = fs.lstatSync(literal);
  } catch (err) {
    const error = err as { code?: unknown } | null | undefined;
    if (error?.code !== 'ENOENT') {
      throw new PlatformError('DATA_DIR_INVALID', `${label} 不可访问`);
    }
  }
  if (stat?.isSymbolicLink()) {
    throw new PlatformError('DATA_DIR_SYMLINK', `${label} 不能是符号链接`);
  }
  if (stat && !stat.isDirectory()) {
    throw new PlatformError('DATA_DIR_INVALID', `${label} 必须是目录`);
  }
  const real = realpathAllowMissing(literal, label);
  for (const candidate of new Set([literal, real])) {
    assertNotForbiddenDataDir(candidate, label, { allowDataRoot });
  }
  return { literal, real, existed: Boolean(stat) };
}

function resolveParentDir(databasePath: string): string {
  const parent = path.dirname(databasePath);
  let real: string;
  try {
    real = fs.realpathSync(parent);
  } catch {
    throw new PlatformError('DATABASE_TARGET_INVALID', '数据库父目录不存在或不可访问');
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(real);
  } catch {
    throw new PlatformError('DATABASE_TARGET_INVALID', '数据库父目录不可访问');
  }
  if (!stat.isDirectory()) {
    throw new PlatformError('DATABASE_TARGET_INVALID', '数据库父目录不是目录');
  }
  return real;
}

function inspectTarget(databasePath: string): { existed: boolean } {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(databasePath);
  } catch (err) {
    const error = err as { code?: unknown } | null | undefined;
    if (error?.code === 'ENOENT') return { existed: false };
    throw new PlatformError('DATABASE_TARGET_INVALID', '数据库目标不可访问');
  }
  if (stat.isSymbolicLink()) {
    throw new PlatformError('DATABASE_TARGET_SYMLINK', '数据库目标不能是符号链接');
  }
  if (!stat.isFile()) {
    throw new PlatformError('DATABASE_TARGET_INVALID', '数据库目标必须是普通文件');
  }
  return { existed: true };
}

/** 只做路径校验，不打开连接。 */
export function assertDatabaseTarget(databasePath: string): { existed: boolean } {
  assertAbsolutePath(databasePath, 'databasePath');
  resolveParentDir(databasePath);
  return inspectTarget(databasePath);
}

function setBusyTimeout(db: PlatformDatabase, busyTimeoutMs: number): void {
  try {
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
  } catch (err) {
    throw new PlatformError('DATABASE_OPEN_FAILED', '设置数据库 busy_timeout 失败', {
      cause: err,
    });
  }
}

function pragmaScalar(db: PlatformDatabase, statement: string): string {
  const row = db.prepare(statement).get() as Record<string, unknown> | undefined;
  if (row === undefined) return '';
  const value = Object.values(row)[0];
  return value === undefined || value === null ? '' : String(value);
}

/** 读取回退开关：默认 WAL；SUB_DECK_SQLITE_JOURNAL_MODE=delete 切回 DELETE+FULL。 */
export function resolveSqliteJournalMode(env: NodeJS.ProcessEnv = process.env): SqliteJournalMode {
  const raw = String(env[SQLITE_JOURNAL_MODE_ENV] ?? '')
    .trim()
    .toLowerCase();
  if (!raw) return SQLITE_JOURNAL_MODE;
  if (raw === 'wal' || raw === 'delete') return raw;
  throw new PlatformError(
    'DATABASE_MODE_UNSUPPORTED',
    `${SQLITE_JOURNAL_MODE_ENV} 只支持 wal 或 delete`,
  );
}

/** journal_mode 切换重试步长；预算与 busy_timeout 对齐，覆盖并发首启的瞬态竞争。 */
const JOURNAL_MODE_RETRY_DELAY_MS = 100;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isBusyError(err: unknown): boolean {
  const error = err as { errcode?: number; message?: string } | null | undefined;
  const message = String(error?.message || '');
  return (
    error?.errcode === 5 ||
    error?.errcode === 6 ||
    /database is locked|database table is locked|SQLITE_BUSY/i.test(message)
  );
}

/**
 * 切换 journal_mode 并读回校验。
 *
 * SQLite 切换 journal_mode 需要独占锁，且为避免死锁**不调用 busy handler**：
 * 另一个连接正在切换（未完成）时，已设置的 busy_timeout 不生效，PRAGMA 立即抛
 * SQLITE_BUSY，或静默返回旧模式。并发首次启动（如两个迁移 runner 同时建库）
 * 必然存在该窗口；对方完成后本方 readback 立即一致（已处目标模式时 PRAGMA 是
 * 无锁 no-op）。因此 BUSY 与「静默未切换」在 busy_timeout 预算内有界重试；
 * 其余硬错误（文件系统不支持等）与预算耗尽仍保持原样 fail-fast，不静默降级。
 */
function enableJournalMode(
  db: PlatformDatabase,
  mode: SqliteJournalMode,
  busyTimeoutMs: number,
): void {
  const target = mode === 'wal' ? 'WAL' : 'DELETE';
  const deadline = Date.now() + Math.max(busyTimeoutMs, DEFAULT_BUSY_TIMEOUT_MS);
  let lastCause: unknown;
  for (;;) {
    let readback = '';
    let busy = false;
    try {
      const changed = db.prepare(`PRAGMA journal_mode = ${target}`).get() as
        Record<string, unknown> | undefined;
      readback = String(changed?.journal_mode ?? '').toLowerCase();
      if (readback === mode) readback = pragmaScalar(db, 'PRAGMA journal_mode').toLowerCase();
    } catch (err) {
      if (!isBusyError(err)) {
        // 非锁竞争的硬错误不重试：与既有行为一致，立即失败并携带 cause。
        throw new PlatformError(
          'DATABASE_MODE_UNSUPPORTED',
          mode === 'wal'
            ? '数据库无法启用 WAL 日志模式；请使用本地文件系统'
            : '数据库无法切换到 DELETE 日志模式；请确认没有活动连接',
          { cause: err },
        );
      }
      busy = true;
      lastCause = err;
    }
    if (!busy && readback === mode) return;
    if (!busy) lastCause = new Error(`journal_mode 切换读回为 ${readback || '空'}`);
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    sleepSync(Math.min(JOURNAL_MODE_RETRY_DELAY_MS, remaining));
  }
  throw new PlatformError(
    'DATABASE_MODE_UNSUPPORTED',
    mode === 'wal'
      ? '数据库不支持 WAL 日志模式；请使用本地文件系统'
      : '数据库未能切换到 DELETE 日志模式；请确认没有活动连接',
    { cause: lastCause },
  );
}

function enforceFullSynchronous(db: PlatformDatabase): void {
  try {
    db.prepare('PRAGMA synchronous = FULL').get();
    if (Number(pragmaScalar(db, 'PRAGMA synchronous')) === SQLITE_SYNCHRONOUS_FULL) return;
  } catch (err) {
    throw new PlatformError('DATABASE_MODE_UNSUPPORTED', '数据库无法启用 synchronous=FULL', {
      cause: err,
    });
  }
  throw new PlatformError('DATABASE_MODE_UNSUPPORTED', '数据库 synchronous=FULL 未生效');
}

/** -wal/-shm/-journal 不得被 group/other 读写；发现过宽权限时收紧为 0600。 */
export function tightenSqliteSidecars(databasePath: string): void {
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
    const sidecar = `${databasePath}${suffix}`;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(sidecar);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) continue;
    if ((stat.mode & 0o077) === 0) continue;
    try {
      fs.chmodSync(sidecar, 0o600);
    } catch (err) {
      throw new PlatformError('DATABASE_PERMISSIONS_FAILED', '数据库日志文件权限收紧失败', {
        cause: err,
      });
    }
  }
}

/** 写连接统一模式：busy_timeout + WAL/DELETE + synchronous=FULL，读回校验失败即 fail-fast。 */
export function configureWriteConnection(
  db: PlatformDatabase,
  databasePath: string,
  busyTimeoutMs: number = DEFAULT_BUSY_TIMEOUT_MS,
  mode: SqliteJournalMode = resolveSqliteJournalMode(),
): void {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  setBusyTimeout(db, timeout);
  enableJournalMode(db, mode, timeout);
  enforceFullSynchronous(db);
  tightenSqliteSidecars(databasePath);
}

/** 以 immutable 只读打开快照：不创建 -wal/-shm，不写源目录。 */
export function openImmutableSnapshot(databasePath: string): PlatformDatabase {
  try {
    return new Database(`${pathToFileURL(databasePath).href}?immutable=1`, { readOnly: true });
  } catch (err) {
    throw new PlatformError('DATABASE_OPEN_FAILED', '无法只读打开数据库快照', { cause: err });
  }
}

function hasSidecarFile(databasePath: string): boolean {
  return SQLITE_SIDECAR_SUFFIXES.some((suffix) => fs.existsSync(`${databasePath}${suffix}`));
}

/**
 * 受控临时副本校验连接（M1）：把源库与已有 sidecar 复制到 0700 临时目录后再打开，
 * 校验失败或关闭都不触碰源文件（不改写库头、不 checkpoint、不删除/新增 sidecar）。
 * 源库不存在或无法复制时返回 null 或抛错；调用方负责在 finally 调用 cleanup。
 */
export function openDatabaseCopyForReadCheck(
  databasePath: string,
  { busyTimeoutMs }: { busyTimeoutMs?: number } = {},
): { db: PlatformDatabase; cleanup: () => void } | null {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  const { existed } = assertDatabaseTarget(databasePath);
  if (!existed) return null;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-check-'));
  try {
    fs.chmodSync(tempDir, 0o700);
    const tempDbPath = path.join(tempDir, path.basename(databasePath));
    fs.copyFileSync(databasePath, tempDbPath, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(tempDbPath, 0o600);
    for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
      const source = `${databasePath}${suffix}`;
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(source);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      const target = `${tempDbPath}${suffix}`;
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(target, 0o600);
    }
    const { db } = openPlatformDatabase(tempDbPath, { busyTimeoutMs: timeout, applyMode: false });
    let closed = false;
    return {
      db,
      cleanup: () => {
        if (closed) return;
        closed = true;
        try {
          db.close();
        } catch {
          /* ignore */
        }
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      },
    };
  } catch (err) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/**
 * 打开平台数据库。是否建库/迁移由调用方决定；本函数只做目标校验、
 * 新文件 0600、busy_timeout，以及默认对非只读连接应用 WAL+FULL（或 env 回退 DELETE+FULL）。
 * applyMode=false 仅供不写库的校验连接使用（密钥/迁移预检走副本校验）：
 * 只设 busy_timeout，避免在密钥校验前改写库头/创建 sidecar。
 */
export function openPlatformDatabase(
  databasePath: string,
  {
    busyTimeoutMs,
    readOnly = false,
    applyMode = true,
  }: { busyTimeoutMs?: number; readOnly?: boolean; applyMode?: boolean } = {},
): { db: PlatformDatabase; existed: boolean } {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  const { existed } = assertDatabaseTarget(databasePath);
  let db: PlatformDatabase;
  try {
    if (readOnly && !hasSidecarFile(databasePath)) {
      db = openImmutableSnapshot(databasePath);
    } else {
      db = readOnly ? new Database(databasePath, { readOnly: true }) : new Database(databasePath);
    }
  } catch (err) {
    if (err instanceof PlatformError) throw err;
    throw new PlatformError('DATABASE_OPEN_FAILED', '无法打开数据库', { cause: err });
  }
  try {
    // 目标库强制 0600（新建与既有库都收紧），readOnly 不改变源文件权限。
    if (!readOnly) fs.chmodSync(databasePath, 0o600);
    if (readOnly || !applyMode) setBusyTimeout(db, timeout);
    else configureWriteConnection(db, databasePath, timeout);
  } catch (err) {
    db.close();
    if (err instanceof PlatformError) throw err;
    throw new PlatformError('DATABASE_OPEN_FAILED', '初始化数据库连接失败', { cause: err });
  }
  return { db, existed };
}
