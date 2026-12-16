/*
 * 测试临时目录清理公共件（技术债批 AC-02/AC-03，2026-12-02；W3-5 AC-07 扩展）。
 *
 * 只清理本测试创建的精确目录：
 * - 删除前断言 resolved 路径位于系统临时目录之下且 basename 以本测试前缀开头；
 *   仓库根 / 仓库 data/ / 家目录 / 文件系统根 / os.tmpdir() 根与外部传入（非本 helper
 *   创建）的 DATA_DIR、E2E_DATA_DIR 一律不碰。
 * - 删除前 lstat：符号链接与非目录不删除、不跟随；支持注册表与信号清理。
 * - 清理异常只输出固定前缀 [test-cleanup] 的可诊断警告并返回失败标记，
 *   不抛出、不改变用例结论/退出码，不打印文件内容或密钥。
 * - rmSyncImpl 可注入，便于单测验证“失败不抛、只删一次”。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLEANUP_PREFIX = '[test-cleanup]';
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const REPO_DATA_DIR = path.join(REPO_ROOT, 'data');
// 由本 helper 创建的精确目录；用于区分外部传入的 DATA_DIR/E2E_DATA_DIR。
const createdByHelper = new Set<string>();

export interface CleanupResult {
  ok: boolean;
  skipped: boolean;
  error: string;
}

export interface CleanupTempDirOptions {
  prefix?: string;
  rmSyncImpl?: typeof fs.rmSync;
  tmpRoot?: string;
}

export interface TempKey {
  cleanup: () => void;
  [key: string]: unknown;
}

export interface TempDirRegistry {
  create: (prefix: string) => string;
  track: (dir: string, prefix: string) => void;
  cleanup: (dir: string) => CleanupResult;
  cleanupAll: () => CleanupResult[];
  directories: () => string[];
}

export interface TempDirRegistryOptions {
  after?: (fn: () => void) => void;
  rmSyncImpl?: typeof fs.rmSync;
  log?: (line: string) => void;
}

function validPrefix(prefix: string): boolean {
  return (
    typeof prefix === 'string' &&
    prefix.length > 0 &&
    !prefix.includes('/') &&
    !prefix.includes('\\') &&
    prefix !== '.' &&
    prefix !== '..'
  );
}

/** 在系统临时目录下创建唯一目录，返回 mkdtempSync 的精确绝对路径。 */
export function createTempDir(prefix: string): string {
  if (!validPrefix(prefix)) throw new Error(`临时目录前缀非法：${String(prefix)}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdByHelper.add(path.resolve(dir));
  return dir;
}

/** 仅当目录位于系统临时目录之下且 basename 以 prefix 开头时视为本测试受控目录。 */
export function isManagedTempDir(
  dir: string,
  prefix: string,
  tmpRoot: string = os.tmpdir(),
): boolean {
  if (typeof dir !== 'string' || dir.length === 0) return false;
  if (!validPrefix(prefix)) return false;
  const resolved = path.resolve(dir);
  const tmp = path.resolve(tmpRoot);
  if (resolved === tmp || !resolved.startsWith(`${tmp}${path.sep}`)) return false;
  if (!path.basename(resolved).startsWith(prefix)) return false;
  return !isForbiddenPath(resolved);
}

function isForbiddenPath(resolved: string): boolean {
  const root = path.parse(resolved).root;
  if (resolved === root || resolved === path.resolve(os.homedir())) return true;
  if (resolved === REPO_ROOT || resolved === path.resolve(REPO_DATA_DIR)) return true;
  if (resolved.startsWith(`${path.resolve(REPO_DATA_DIR)}${path.sep}`)) return true;
  for (const key of ['DATA_DIR', 'E2E_DATA_DIR']) {
    const value = process.env[key];
    if (!value) continue;
    const envPath = path.resolve(value);
    if (resolved === envPath && !createdByHelper.has(resolved)) return true;
  }
  return false;
}

function warnCleanup(message: string, log?: (line: string) => void): void {
  (log || console.warn)(`${CLEANUP_PREFIX} ${message}`);
}

function errorCode(err: unknown): string {
  if (typeof err !== 'object' || err === null) return '';
  if ('code' in err && typeof err.code === 'string') return err.code;
  if ('name' in err && typeof err.name === 'string') return err.name;
  return '';
}

/**
 * 删除本测试创建的临时目录，失败只诊断不抛出。
 * 返回 { ok, skipped, error }：ok=false 时 skipped 表示未执行删除（路径不受控/符号链接），
 * error 为错误码/名称（无 message，避免泄漏路径细节）。
 */
export function cleanupTempDir(
  dir: string,
  { prefix, rmSyncImpl = fs.rmSync, tmpRoot = os.tmpdir() }: CleanupTempDirOptions = {},
): CleanupResult {
  if (!isManagedTempDir(dir, prefix ?? '', tmpRoot)) {
    warnCleanup(`跳过清理不受控临时目录：${String(dir)}（不在系统临时目录内或前缀不匹配）`);
    return { ok: false, skipped: true, error: '' };
  }
  const resolved = path.resolve(dir);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(resolved);
  } catch (err) {
    const code = errorCode(err);
    if (code === 'ENOENT') {
      createdByHelper.delete(resolved);
      return { ok: true, skipped: false, error: '' };
    }
    warnCleanup(`清理临时目录失败：${resolved}（${code || 'Error'}）`);
    return { ok: false, skipped: false, error: code || 'Error' };
  }
  if (stat.isSymbolicLink()) {
    warnCleanup(`跳过清理符号链接：${resolved}`);
    return { ok: false, skipped: true, error: 'symlink' };
  }
  if (!stat.isDirectory()) {
    warnCleanup(`跳过清理非目录路径：${resolved}`);
    return { ok: false, skipped: true, error: 'not-directory' };
  }
  try {
    rmSyncImpl(resolved, { recursive: true, force: true });
    createdByHelper.delete(resolved);
    return { ok: true, skipped: false, error: '' };
  } catch (err) {
    const code = errorCode(err) || 'Error';
    warnCleanup(`清理临时目录失败：${resolved}（${code}）`);
    return { ok: false, skipped: false, error: code };
  }
}

/** 创建带注册/清理能力的临时目录集合：分配即登记，失败路径与 after 钩子统一清理。 */
export function createTempDirRegistry({
  after,
  rmSyncImpl,
}: TempDirRegistryOptions = {}): TempDirRegistry {
  const entries = new Map<string, string>();
  const remove = (dir: string): CleanupResult => {
    const prefix = entries.get(path.resolve(dir)) || path.basename(dir).split('-')[0];
    const result = cleanupTempDir(dir, { prefix, rmSyncImpl, tmpRoot: os.tmpdir() });
    if (result.ok || result.error === 'ENOENT') entries.delete(path.resolve(dir));
    return result;
  };
  const registry: TempDirRegistry = {
    create(prefix) {
      const dir = createTempDir(prefix);
      entries.set(path.resolve(dir), prefix);
      return dir;
    },
    track(dir, prefix) {
      entries.set(path.resolve(dir), prefix);
    },
    cleanup(dir) {
      return remove(dir);
    },
    cleanupAll() {
      const results: CleanupResult[] = [];
      for (const dir of [...entries.keys()].reverse()) results.push(remove(dir));
      return results;
    },
    directories() {
      return [...entries.keys()];
    },
  };
  if (after) after(() => void registry.cleanupAll());
  return registry;
}

const SIGNAL_EXIT: Record<string, number> = { SIGINT: 130, SIGTERM: 143 };

/**
 * 注册 SIGINT/SIGTERM 清理：先同步清理，再按 128+信号退出；返回卸载函数。
 * 可用于测试子进程模拟信号退出，验证已登记目录必删。
 */
export function installTempSignalCleanup(cleanup: () => void): () => void {
  let cleaned = false;
  const run = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      cleanup();
    } finally {
      /* 清理失败已由 cleanup 记录，不覆盖信号退出 */
    }
  };
  const listeners: Array<[NodeJS.Signals, () => void]> = [];
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const handler = () => {
      run();
      process.exit(SIGNAL_EXIT[signal] || 1);
    };
    listeners.push([signal, handler]);
    process.once(signal, handler);
  }
  const exitHandler = () => run();
  process.once('exit', exitHandler);
  return () => {
    for (const [signal, handler] of listeners) process.off(signal, handler);
    process.off('exit', exitHandler);
  };
}
