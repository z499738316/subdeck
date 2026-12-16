// 测试/脚本临时目录安全清理公共件：
// - 只删除位于系统临时目录下、名称匹配自身前缀且带所有权标记（可选）的目录；
// - 删除前 lstat 拒绝符号链接与非目录；不跟随链接、不删除外部传入或仓库内路径；
// - 删除失败只告警（不含文件内容/密钥），不改变调用方退出码；
// - 支持 SIGINT/SIGTERM 清理后按 128+信号 退出。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const OWNED_MARKER_FILE = '.subdeck-temp-owned';

export interface RemoveOwnedOptions {
  prefix?: string;
  requireMarker?: string | null;
  markerContent?: unknown;
  tmpRoot?: string;
  rmSyncImpl?: typeof fs.rmSync;
  log?: (line: string) => void;
}

export interface RemoveOwnedResult {
  ok: boolean;
  skipped: boolean;
  error: string;
}

function errorCode(err: unknown): string {
  if (typeof err !== 'object' || err === null) return '';
  if ('code' in err && typeof err.code === 'string') return err.code;
  if ('name' in err && typeof err.name === 'string') return err.name;
  return '';
}

export function isInsideTmp(dir: string, tmpRoot: string = os.tmpdir()): boolean {
  if (typeof dir !== 'string' || !dir) return false;
  const resolved = path.resolve(dir);
  const root = path.resolve(tmpRoot);
  return resolved !== root && resolved.startsWith(`${root}${path.sep}`);
}

export function hasOwnershipMarker(dir: string, marker: string = OWNED_MARKER_FILE): boolean {
  const file = path.join(dir, marker);
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

/** 创建带所有权标记的临时目录；标记写入失败时立即删除已创建目录并抛出。 */
export function createOwnedTempDir(
  prefix: string,
  {
    marker = OWNED_MARKER_FILE,
    content = '1',
    mode,
  }: { marker?: string; content?: unknown; mode?: number } = {},
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    if (mode !== undefined) fs.chmodSync(dir, mode);
    const data = typeof content === 'string' ? content : JSON.stringify(content);
    fs.writeFileSync(path.join(dir, marker), data);
    return dir;
  } catch (err) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 清理失败不掩盖原始错误 */
    }
    throw err;
  }
}

/** 读取所有权标记内容（仅读标记文件本身，不遍历目录、不读密钥/数据文件）。 */
export function readOwnershipMarker(
  dir: string,
  marker: string = OWNED_MARKER_FILE,
): string | null {
  const file = path.join(dir, marker);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function defaultWarn(line: string): void {
  console.warn(line);
}

/**
 * 安全删除自有临时目录：tmpRoot 子目录 + basename 前缀匹配 + lstat 非符号链接目录 +
 * 可选所有权标记；失败只告警并返回失败标记。
 */
export function removeOwnedTempDir(
  dir: string,
  {
    prefix,
    requireMarker = null,
    tmpRoot = os.tmpdir(),
    rmSyncImpl = fs.rmSync,
    log = defaultWarn,
  }: RemoveOwnedOptions = {},
): RemoveOwnedResult {
  const resolved = path.resolve(String(dir || ''));
  const base = path.basename(resolved);
  if (!isInsideTmp(resolved, tmpRoot) || !prefix || !base.startsWith(prefix)) {
    log(`[tmp-cleanup] 跳过不受控临时目录：${resolved}（不在临时目录内或前缀不匹配）`);
    return { ok: false, skipped: true, error: '' };
  }
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(resolved);
  } catch (err) {
    return { ok: true, skipped: false, error: errorCode(err) };
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    log(`[tmp-cleanup] 跳过符号链接或非目录：${resolved}`);
    return { ok: false, skipped: true, error: 'not-directory' };
  }
  if (requireMarker && !hasOwnershipMarker(resolved, requireMarker)) {
    log(`[tmp-cleanup] 跳过缺少所有权标记的目录：${resolved}`);
    return { ok: false, skipped: true, error: 'missing-marker' };
  }
  try {
    rmSyncImpl(resolved, { recursive: true, force: true });
    return { ok: true, skipped: false, error: '' };
  } catch (err) {
    const code = errorCode(err) || 'Error';
    log(`[tmp-cleanup] 清理临时目录失败：${resolved}（${code}）`);
    return { ok: false, skipped: false, error: code };
  }
}

const SIGNAL_CODES: Record<string, number> = { SIGINT: 130, SIGTERM: 143 };

/**
 * 安装 SIGINT/SIGTERM 清理：先同步清理（幂等），再按 128+signal 退出。
 * 返回卸载函数，便于测试/短生命周期脚本恢复监听。
 */
export function installSignalCleanup(cleanup: () => void): () => void {
  let running = false;
  const handlers: Array<[NodeJS.Signals, () => void]> = [];
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const handler = () => {
      if (running) return;
      running = true;
      try {
        cleanup();
      } finally {
        process.exit(SIGNAL_CODES[signal] || 1);
      }
    };
    handlers.push([signal, handler]);
    process.once(signal, handler);
  }
  return () => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  };
}

/** 清理一组创建的临时目录，全部失败不影响其他目录；返回失败数量。 */
export function cleanupOwnedTempDirs(
  dirs: string[],
  { prefix, requireMarker = null, log = defaultWarn }: RemoveOwnedOptions = {},
): number {
  let failures = 0;
  for (const dir of dirs) {
    const result = removeOwnedTempDir(dir, { prefix, requireMarker, log });
    if (!result.ok && !result.skipped) failures += 1;
  }
  return failures;
}
