/*
 * 平台数据库文件校验与打开（B2-AC-02/05）。
 *
 * - 只接受绝对路径；父目录必须真实存在且是目录（realpath 解析）。
 * - 目标已存在时必须是普通文件，拒绝符号链接；新建/既有目标 chmod 0600。
 * - dataDir 策略（B2 返工 M2）：字面路径与 realpath 都不得是文件系统根、/data
 *   或仓库 data；dataDir 自身不允许是符号链接，父级符号链接按 realpath 复检。
 * - busy_timeout 只在显式打开时设置，默认 5000ms。
 * - 错误信息不含绝对路径，便于 CLI 输出脱敏。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from 'node:sqlite';
import type { PlatformDatabase } from '../types/db.js';
import { PlatformError } from './errors.js';

export const DEFAULT_BUSY_TIMEOUT_MS = 5000;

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

/**
 * 打开平台数据库。是否建库/迁移由调用方决定；本函数只做目标校验、
 * 新文件 0600 与 busy_timeout，不执行任何迁移。
 */
export function openPlatformDatabase(
  databasePath: string,
  { busyTimeoutMs, readOnly = false }: { busyTimeoutMs?: number; readOnly?: boolean } = {},
): { db: PlatformDatabase; existed: boolean } {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  const { existed } = assertDatabaseTarget(databasePath);
  let db: PlatformDatabase;
  try {
    db = readOnly ? new Database(databasePath, { readOnly: true }) : new Database(databasePath);
  } catch (err) {
    throw new PlatformError('DATABASE_OPEN_FAILED', '无法打开数据库', { cause: err });
  }
  try {
    // 目标库强制 0600（新建与既有库都收紧），readOnly 不改变源文件权限。
    if (!readOnly) fs.chmodSync(databasePath, 0o600);
    setBusyTimeout(db, timeout);
  } catch (err) {
    db.close();
    if (err instanceof PlatformError) throw err;
    throw new PlatformError('DATABASE_OPEN_FAILED', '初始化数据库连接失败', { cause: err });
  }
  return { db, existed };
}
