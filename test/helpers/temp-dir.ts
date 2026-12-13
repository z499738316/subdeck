/*
 * 测试临时目录清理公共件（技术债批 AC-02/AC-03，2026-12-02）。
 *
 * 只清理本测试通过 createTempDir(prefix) 创建的精确目录：
 * - 删除前断言 resolved 路径位于系统临时目录之下且 basename 以本测试前缀开头；
 *   环境变量（DATA_DIR/TMPDIR）、os.tmpdir() 根、仓库 data/ 与前缀 glob 一律不碰。
 * - 清理异常只输出固定前缀 [test-cleanup] 的可诊断警告并返回失败标记，
 *   不抛出、不改变用例结论/退出码，不打印文件内容或密钥。
 * - rmSyncImpl 可注入，便于单测验证“失败不抛、只删一次”。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLEANUP_PREFIX = '[test-cleanup]';

export interface CleanupResult {
  ok: boolean;
  skipped: boolean;
  error: string;
}

export interface CleanupTempDirOptions {
  prefix?: string;
  rmSyncImpl?: typeof fs.rmSync;
}

/** 在系统临时目录下创建唯一目录，返回 mkdtempSync 的精确绝对路径。 */
export function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 仅当目录位于系统临时目录之下且 basename 以 prefix 开头时视为本测试受控目录。 */
export function isManagedTempDir(dir: string, prefix: string): boolean {
  if (typeof dir !== 'string' || dir.length === 0) return false;
  if (typeof prefix !== 'string' || prefix.length === 0) return false;
  const resolved = path.resolve(dir);
  const tmpRoot = path.resolve(os.tmpdir());
  if (resolved === tmpRoot || !resolved.startsWith(`${tmpRoot}${path.sep}`)) return false;
  return path.basename(resolved).startsWith(prefix);
}

function warnCleanup(message: string): void {
  console.warn(`${CLEANUP_PREFIX} ${message}`);
}

function errorCode(err: unknown): string {
  if (typeof err !== 'object' || err === null) return '';
  if ('code' in err && typeof err.code === 'string') return err.code;
  if ('name' in err && typeof err.name === 'string') return err.name;
  return '';
}

/**
 * 删除本测试创建的临时目录，失败只诊断不抛出。
 * 返回 { ok, skipped, error }：ok=false 时 skipped 表示未执行删除（路径不受控），
 * error 为错误码/名称（无 message，避免泄漏路径细节）。
 */
export function cleanupTempDir(
  dir: string,
  { prefix, rmSyncImpl = fs.rmSync }: CleanupTempDirOptions = {},
): CleanupResult {
  if (!isManagedTempDir(dir, prefix ?? '')) {
    warnCleanup(`跳过清理不受控临时目录：${String(dir)}（不在系统临时目录内或前缀不匹配）`);
    return { ok: false, skipped: true, error: '' };
  }
  try {
    rmSyncImpl(dir, { recursive: true, force: true });
    return { ok: true, skipped: false, error: '' };
  } catch (err) {
    const code = errorCode(err) || 'Error';
    warnCleanup(`清理临时目录失败：${dir}（${code}）`);
    return { ok: false, skipped: false, error: code };
  }
}
