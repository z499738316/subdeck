/*
 * 数据目录生命周期互斥锁（跨进程、同步、无第三方依赖）：
 * - 服务启动持锁直到关闭；恢复/人工恢复在替换前非阻塞获取独占锁，服务运行中直接拒绝。
 * - 锁文件为 `DATA_DIR/.subdeck.lock`（0600），完整内容经临时文件 + 原子 link 发布，
 *   读到的锁始终不是半写状态；释放时按 token 校验归属，避免误删新持有者。
 * - 陈旧锁判定：仅同主机且持有进程已不存在（含重启后 PID 被当前进程复用的旧锁）视为陈旧，
 *   可安全清理；跨主机/元数据不可读一律 fail-closed（需人工确认无服务运行后清理，
 *   避免旧容器仍在运行时被误接管导致双实例写同一 SQLite）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PlatformError } from './errors.js';

export const DATA_DIR_LOCK_FILE = '.subdeck.lock';

export type DataDirLockRole = 'service' | 'restore' | string;

interface LockInfo {
  token?: unknown;
  pid?: unknown;
  hostname?: unknown;
  role?: unknown;
}

export interface DataDirLock {
  readonly lockPath: string;
  readonly role: DataDirLockRole;
  release(): void;
}

function readLockRaw(lockPath: string): string | null {
  try {
    return fs.readFileSync(lockPath, 'utf8');
  } catch {
    return null;
  }
}

function parseLock(raw: string | null): LockInfo | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as LockInfo)
      : null;
  } catch {
    return null;
  }
}

/** 本进程当前持有的锁 token；用于把同 PID 的旧残留锁（容器重启/PID 复用）与自身持锁区分开。 */
const heldTokens = new Set<string>();

function localOwnerAlive(info: LockInfo | null, hostname: string): boolean | 'unknown' {
  if (!info || info.hostname !== hostname) return 'unknown';
  const pid = Number(info.pid);
  if (!Number.isInteger(pid) || pid <= 0) return 'unknown';
  if (pid === process.pid) {
    // 同 PID 只有在锁属于本进程本次持有时才算存活；否则是上次进程退出后 PID 被复用的残留锁
    // （容器内 node 常为固定 PID，崩溃重启后必然命中），按陈旧锁清理。
    return typeof info.token === 'string' && heldTokens.has(info.token);
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    return code === 'ESRCH' ? false : true;
  }
}

function lockErrorMessage(role: DataDirLockRole): string {
  if (role === 'service') {
    return '数据目录已被其他服务实例占用，无法启动（如确认无运行中实例，请检查残留 .subdeck.lock）';
  }
  return '数据目录正被服务或其他进程占用（服务运行中或残留 .subdeck.lock 锁文件）；请先停止服务并确认后重试';
}

function staleAllowed(info: LockInfo | null, hostname: string): boolean {
  // 只有同主机且持有进程已退出的锁才视为陈旧；存活、跨主机（容器重建）或元数据不可读一律
  // fail-closed，避免旧容器仍运行时被新实例误接管（SQLite 不支持多实例共享）。
  return localOwnerAlive(info, hostname) === false;
}

/** 原子移除已确认陈旧的锁：先 rename 到墓碑并核对内容，防止误删刚被其他进程替换的新锁。 */
function breakStaleLock(lockPath: string, observedRaw: string): boolean {
  const tomb = `${lockPath}.stale-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.renameSync(lockPath, tomb);
  } catch {
    return false;
  }
  const movedRaw = readLockRaw(tomb);
  if (movedRaw !== observedRaw) {
    // 竞态：移走的是新锁，尽量原样放回后按占用处理；放回失败保留墓碑可人工恢复。
    try {
      if (!fs.existsSync(lockPath)) {
        fs.linkSync(tomb, lockPath);
        fs.rmSync(tomb, { force: true });
      }
    } catch {
      /* 放回失败按占用处理，保留墓碑可人工恢复 */
    }
    return false;
  }
  fs.rmSync(tomb, { force: true });
  return true;
}

function publishLock(lockPath: string, content: string): boolean {
  const temp = `${lockPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(temp, content, { mode: 0o600, flag: 'wx' });
  try {
    fs.linkSync(temp, lockPath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'EEXIST') return false;
    throw err;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function acquireDataDirLock(
  dataDir: string,
  { role = 'process' }: { role?: DataDirLockRole } = {},
): DataDirLock {
  const lockPath = path.join(dataDir, DATA_DIR_LOCK_FILE);
  const hostname = os.hostname();
  const token = crypto.randomUUID();
  const content = JSON.stringify({ token, pid: process.pid, hostname, role });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    let published: boolean;
    try {
      published = publishLock(lockPath, content);
    } catch (err) {
      throw new PlatformError('DATA_DIR_LOCK_FAILED', '无法建立数据目录互斥锁', { cause: err });
    }
    if (published) {
      heldTokens.add(token);
      let released = false;
      return {
        lockPath,
        role,
        release() {
          if (released) return;
          released = true;
          heldTokens.delete(token);
          try {
            const raw = readLockRaw(lockPath);
            if (parseLock(raw)?.token === token) fs.rmSync(lockPath, { force: true });
          } catch {
            /* 释放失败保留锁文件，后续按陈旧锁处理 */
          }
        },
      };
    }
    const raw = readLockRaw(lockPath);
    if (raw === null) continue; // 刚被释放，立即重试
    const info = parseLock(raw);
    if (!staleAllowed(info, hostname)) {
      throw new PlatformError('DATA_DIR_BUSY', lockErrorMessage(role));
    }
    if (!breakStaleLock(lockPath, raw)) {
      throw new PlatformError('DATA_DIR_BUSY', lockErrorMessage(role));
    }
  }
  throw new PlatformError('DATA_DIR_BUSY', lockErrorMessage(role));
}
